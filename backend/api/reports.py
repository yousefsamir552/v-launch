import re
from collections import defaultdict
from datetime import datetime, date, timedelta
from decimal import Decimal, ROUND_HALF_UP, InvalidOperation
from django.db.models import Sum, Q
from django.db.models.functions import TruncDate, TruncWeek, TruncMonth
from django.utils import timezone
from .models import (
    CuttingRecord,
    PrintDispatch,
    QCRecord,
    SewingDispatch,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelTimeline,
    ModelRequirement,
    ModelAccessory,
    FabricTransaction,
    Accessory,
    AccessoryTransaction,
    PackagingMaterialTransaction,
    DozenProductionRun,
    DozenProductionLog,
    FinishedGoodsStock,
    FactoryBrand,
    SizeDef,
    FinishingRecord,
    AssemblyStageRecord,
    Workshop,
    WorkshopEvaluation,
    WORKSHOP_EVALUATION_STAGE_LABELS,
    WORKSHOP_EVALUATION_CRITERIA,
    get_workshop_criteria_defs,
    compute_timeliness_score,
    compute_repairs_score,
    compute_scrap_score,
    compute_sewing_weighted_score,
    ReportVelocityMonitor,
    VELOCITY_MONITOR_DEPARTMENT_LABELS,
    VELOCITY_MONITOR_UNIT_LABELS,
    VELOCITY_MONITOR_PERIOD_LABELS,
    VELOCITY_MONITOR_GRANULARITY_LABELS,
    GlobalSettings,
    PART_TYPE_CHOICES,
    COMPOSITION_TO_PARTS,
    GARMENT_COMPOSITION_CHOICES,
)

_ARABIC_DIACRITICS_RE = re.compile(r'[\u0617-\u061A\u064B-\u0652\u0670\u0640]')


def _normalize_arabic(text) -> str:
    """توحيد الحروف العربية للبحث المتسامح (أ/إ/آ -> ا، ة -> ه، ى -> ي، وحذف التشكيل)."""
    raw = str(text or '').strip().lower()
    if not raw:
        return ''
    cleaned = _ARABIC_DIACRITICS_RE.sub('', raw)
    cleaned = (
        cleaned.replace('أ', 'ا')
        .replace('إ', 'ا')
        .replace('آ', 'ا')
        .replace('ٱ', 'ا')
        .replace('ة', 'ه')
        .replace('ى', 'ي')
    )
    return cleaned


def _resolve_brand_filter(brand_id):
    """يحوّل brand_id (pk أو client_id) إلى كائن FactoryBrand أو (None, found_flag)."""
    clean = str(brand_id or '').strip()
    if not clean or clean.lower() in ('all', 'null', 'none'):
        return None, True
    if clean.isdigit():
        brand = FactoryBrand.objects.filter(Q(pk=int(clean)) | Q(client_id=clean)).first()
    else:
        brand = FactoryBrand.objects.filter(client_id=clean).first()
    return brand, brand is not None

def format_arabic_period_label(dt, period_type):
    """
    Formats a datetime or date into a user-friendly Arabic date/week/month string.
    """
    if not dt:
        return 'غير محدد'
    
    if isinstance(dt, datetime):
        d = dt.date()
    else:
        d = dt

    arabic_months = [
        'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
        'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
    ]
    arabic_days = [
        'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد'
    ]

    month_name = arabic_months[d.month - 1]
    day_name = arabic_days[d.weekday()]

    if period_type == 'daily':
        return f"{day_name}، {d.day} {month_name} {d.year}"
    elif period_type == 'weekly':
        week_num = d.isocalendar()[1]
        week_end = d + timedelta(days=6)
        end_month = arabic_months[week_end.month - 1]
        return f"الأسبوع {week_num} ({d.day} {month_name} — {week_end.day} {end_month} {week_end.year})"
    elif period_type == 'monthly':
        return f"{month_name} {d.year}"
    
    return str(d)


def _record_date(value):
    """Returns the (local) date of a datetime/date value, or None."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if timezone.is_aware(value):
            value = timezone.localtime(value)
        return value.date()
    return value


def _record_bucket_date(value, period):
    """Buckets a datetime/date in Python exactly like TruncDate/Week/Month.

    daily   → the day itself
    weekly  → Monday of that ISO week
    monthly → first day of that month
    """
    d = _record_date(value)
    if d is None:
        return None
    if period == 'weekly':
        return d - timedelta(days=d.weekday())
    if period == 'monthly':
        return d.replace(day=1)
    return d


def get_production_report(section='cutting', period='daily', date_from=None, date_to=None):
    """
    Generates dynamic aggregated analytics report for:
    - section: 'cutting' | 'printing' | 'qc' | 'sewing'
    - period: 'daily' | 'weekly' | 'monthly'
    - date_from, date_to: optional ISO date strings (YYYY-MM-DD)
    """
    results = []
    summary = {
        'total_pieces': 0,
        'total_models': 0,
        'total_operations': 0,
        'avg_pieces_per_period': 0,
        'section_name': '',
        'period_name': 'يومي' if period == 'daily' else ('أسبوعي' if period == 'weekly' else 'شهري')
    }

    # 1. CUTTING REPORT (تقرير قسم القص)
    if section == 'cutting':
        summary['section_name'] = 'تقرير قسم القص وخطوط الفرش'
        qs = CuttingRecord.objects.filter(model__is_deleted=False).select_related('model').prefetch_related('color_layers')

        if date_from:
            qs = qs.filter(created_at__date__gte=date_from)
        if date_to:
            qs = qs.filter(created_at__date__lte=date_to)

        # استعلام واحد فقط: نجلب كل السجلات المفلترة بالتاريخ ثم نجمّعها في الذاكرة
        # بدلاً من تنفيذ filter/values_list/count لكل فترة زمنية على حدة.
        buckets = defaultdict(lambda: {
            'records': [], 'total_pieces': 0, 'total_layers': 0,
            'model_codes': [], 'cutters': [], 'spreaders': [],
        })
        for rec in qs:
            bucket_date = _record_bucket_date(rec.created_at, period)
            if bucket_date is None:
                continue
            bucket = buckets[bucket_date]
            bucket['records'].append(rec)
            # قصّات/أجزاء فرعية: استهلاك قماش وراقات فقط، لا تُجمع على القطع المقصوصة.
            if not bool(getattr(rec, 'is_sub_cut', False)):
                bucket['total_pieces'] += int(rec.pieces_count or 0)
            bucket['total_layers'] += int(rec.layers_count or 0)
            model_code = rec.model.model_code if rec.model else ''
            if model_code and model_code not in bucket['model_codes']:
                bucket['model_codes'].append(model_code)
            if rec.cutter_name and rec.cutter_name not in bucket['cutters']:
                bucket['cutters'].append(rec.cutter_name)
            if rec.spreader_name and rec.spreader_name not in bucket['spreaders']:
                bucket['spreaders'].append(rec.spreader_name)

        all_models_set = set()

        for bucket_date in sorted(buckets.keys(), reverse=True):
            bucket = buckets[bucket_date]
            model_codes = bucket['model_codes']
            operators = list(dict.fromkeys(bucket['cutters'] + bucket['spreaders']))
            all_models_set.update(model_codes)
            total_pcs = bucket['total_pieces']
            ops_count = len(bucket['records'])

            results.append({
                'period_key': bucket_date.isoformat(),
                'period_label': format_arabic_period_label(bucket_date, period),
                'models_count': len(model_codes),
                'model_codes': model_codes,
                'total_pieces': total_pcs,
                'secondary_metric_label': 'عدد الراقات بالفرشات',
                'secondary_metric_value': bucket['total_layers'],
                'operations_count': ops_count,
                'operators_list': operators,
                'details_list': [
                    {
                        'id': rec.id,
                        'model_code': rec.model.model_code,
                        'spread_number': rec.spread_number,
                        'spreader': rec.spreader_name,
                        'color': rec.fabric_color,
                        'cutter': rec.cutter_name,
                        'pieces': rec.pieces_count,
                        'layers': rec.layers_count,
                        'is_sub_cut': bool(getattr(rec, 'is_sub_cut', False)),
                        'sub_cut_label': getattr(rec, 'sub_cut_label', '') or '',
                        'notes': rec.notes or '',
                        'time': rec.created_at.strftime('%H:%M') if rec.created_at else ''
                    }
                    for rec in bucket['records'][:30]
                ]
            })

            summary['total_pieces'] += total_pcs
            summary['total_operations'] += ops_count

        summary['total_models'] = len(all_models_set)

    # 2. PRINTING REPORT (تقرير المطابع والتطريز)
    elif section == 'printing':
        summary['section_name'] = 'تقرير المطابع والتطريز'
        qs = PrintDispatch.objects.filter(model__is_deleted=False).select_related('model')

        if date_from:
            qs = qs.filter(dispatch_date__gte=date_from)
        if date_to:
            qs = qs.filter(dispatch_date__lte=date_to)

        # استعلام واحد فقط ثم تجميع كامل في الذاكرة.
        buckets = defaultdict(lambda: {
            'records': [], 'total_pieces': 0, 'model_codes': [],
            'shops': [], 'received_count': 0,
        })
        for rec in qs:
            bucket_date = _record_bucket_date(rec.dispatch_date, period)
            if bucket_date is None:
                continue
            bucket = buckets[bucket_date]
            bucket['records'].append(rec)
            bucket['total_pieces'] += int(rec.pieces_count or 0)
            if rec.status in ('تم الاستلام', 'تم الاستلام بالمصنع'):
                bucket['received_count'] += 1
            model_code = rec.model.model_code if rec.model else ''
            if model_code and model_code not in bucket['model_codes']:
                bucket['model_codes'].append(model_code)
            if rec.print_house and rec.print_house not in bucket['shops']:
                bucket['shops'].append(rec.print_house)

        all_models_set = set()

        for bucket_date in sorted(buckets.keys(), reverse=True):
            bucket = buckets[bucket_date]
            model_codes = bucket['model_codes']
            ops_count = len(bucket['records'])
            total_pcs = bucket['total_pieces']

            all_models_set.update(model_codes)

            results.append({
                'period_key': bucket_date.isoformat(),
                'period_label': format_arabic_period_label(bucket_date, period),
                'models_count': len(model_codes),
                'model_codes': model_codes,
                'total_pieces': total_pcs,
                'secondary_metric_label': 'تم استلامها',
                'secondary_metric_value': f"{bucket['received_count']} من {ops_count}",
                'operations_count': ops_count,
                'operators_list': bucket['shops'],
                'details_list': [
                    {
                        'id': rec.id,
                        'model_code': rec.model.model_code,
                        'print_house': rec.print_house,
                        'print_type': rec.print_type,
                        'pieces': rec.pieces_count,
                        'expected_date': str(rec.expected_delivery_date) if rec.expected_delivery_date else '',
                        'status': rec.status,
                        'notes': rec.notes or ''
                    }
                    for rec in bucket['records'][:30]
                ]
            })

            summary['total_pieces'] += total_pcs
            summary['total_operations'] += ops_count

        summary['total_models'] = len(all_models_set)

    # 3. QC REPORT (تقرير الفرز والجودة)
    elif section == 'qc':
        summary['section_name'] = 'تقرير الفرز ومراقبة الجودة (QC)'
        qs = QCRecord.objects.filter(model__is_deleted=False).select_related('model')

        if date_from:
            qs = qs.filter(created_at__date__gte=date_from)
        if date_to:
            qs = qs.filter(created_at__date__lte=date_to)

        # استعلام واحد فقط ثم تجميع كامل في الذاكرة.
        buckets = defaultdict(lambda: {
            'records': [], 'good': 0, 'defects': 0,
            'model_codes': [], 'inspectors': [],
        })
        for rec in qs:
            bucket_date = _record_bucket_date(rec.created_at, period)
            if bucket_date is None:
                continue
            bucket = buckets[bucket_date]
            bucket['records'].append(rec)
            bucket['good'] += int(rec.counted_pieces or 0)
            bucket['defects'] += int(rec.defect_pieces or 0)
            model_code = rec.model.model_code if rec.model else ''
            if model_code and model_code not in bucket['model_codes']:
                bucket['model_codes'].append(model_code)
            if rec.checked_by and rec.checked_by not in bucket['inspectors']:
                bucket['inspectors'].append(rec.checked_by)

        all_models_set = set()

        for bucket_date in sorted(buckets.keys(), reverse=True):
            bucket = buckets[bucket_date]
            model_codes = bucket['model_codes']
            good_pcs = bucket['good']
            defect_pcs = bucket['defects']
            total_pcs = good_pcs + defect_pcs
            ops_count = len(bucket['records'])

            quality_rate = round((good_pcs / total_pcs * 100), 1) if total_pcs > 0 else 100.0

            all_models_set.update(model_codes)

            results.append({
                'period_key': bucket_date.isoformat(),
                'period_label': format_arabic_period_label(bucket_date, period),
                'models_count': len(model_codes),
                'model_codes': model_codes,
                'total_pieces': total_pcs,
                'good_pieces': good_pcs,
                'defect_pieces': defect_pcs,
                'secondary_metric_label': 'الهوالك والعيوب',
                'secondary_metric_value': f"{defect_pcs} ق ({quality_rate}% سليم)",
                'operations_count': ops_count,
                'operators_list': bucket['inspectors'],
                'details_list': [
                    {
                        'id': rec.id,
                        'model_code': rec.model.model_code,
                        'stage': rec.get_stage_display() if hasattr(rec, 'get_stage_display') else rec.stage,
                        'color_name': rec.color_name or '',
                        'size': rec.size or '',
                        'good': rec.counted_pieces,
                        'defects': rec.defect_pieces,
                        'inspector': rec.checked_by,
                        'notes': rec.notes or ''
                    }
                    for rec in bucket['records'][:50]
                ]
            })

            summary['total_pieces'] += total_pcs
            summary['total_operations'] += ops_count

        summary['total_models'] = len(all_models_set)

    # 4. SEWING REPORT (تقرير المكن وخطوط الخياطة)
    elif section == 'sewing':
        summary['section_name'] = 'تقرير قسم المكن وخطوط الخياطة'
        qs = SewingDispatch.objects.filter(model__is_deleted=False).select_related('model')

        if date_from:
            qs = qs.filter(dispatched_date__gte=date_from)
        if date_to:
            qs = qs.filter(dispatched_date__lte=date_to)

        # استعلام واحد فقط ثم تجميع كامل في الذاكرة.
        buckets = defaultdict(lambda: {
            'records': [], 'total_pieces': 0, 'model_codes': [], 'workshops': [],
            'received_count': 0, 'shirt_count': 0, 'pants_count': 0,
            'jacket_count': 0, 'single_count': 0,
        })
        for rec in qs:
            bucket_date = _record_bucket_date(rec.dispatched_date, period)
            if bucket_date is None:
                continue
            bucket = buckets[bucket_date]
            bucket['records'].append(rec)
            pieces = int(rec.pieces_count or 0)
            bucket['total_pieces'] += pieces
            if rec.status in ('تم الاستلام', 'تم الاستلام بالمصنع'):
                bucket['received_count'] += 1
            if rec.piece_type == 'shirt':
                bucket['shirt_count'] += pieces
            elif rec.piece_type == 'pants':
                bucket['pants_count'] += pieces
            elif rec.piece_type == 'jacket':
                bucket['jacket_count'] += pieces
            else:
                bucket['single_count'] += pieces
            model_code = rec.model.model_code if rec.model else ''
            if model_code and model_code not in bucket['model_codes']:
                bucket['model_codes'].append(model_code)
            if rec.workshop_name and rec.workshop_name not in bucket['workshops']:
                bucket['workshops'].append(rec.workshop_name)

        all_models_set = set()

        for bucket_date in sorted(buckets.keys(), reverse=True):
            bucket = buckets[bucket_date]
            model_codes = bucket['model_codes']
            shirt_count = bucket['shirt_count']
            pants_count = bucket['pants_count']
            jacket_count = bucket['jacket_count']
            single_count = bucket['single_count']
            ops_count = len(bucket['records'])
            total_pcs = bucket['total_pieces']

            all_models_set.update(model_codes)
            part_metrics = [f"تيشرت: {shirt_count}", f"بنطلون: {pants_count}"]
            if jacket_count:
                part_metrics.append(f"جاكيت: {jacket_count}")
            if single_count:
                part_metrics.append(f"قطعة واحدة: {single_count}")

            results.append({
                'period_key': bucket_date.isoformat(),
                'period_label': format_arabic_period_label(bucket_date, period),
                'models_count': len(model_codes),
                'model_codes': model_codes,
                'total_pieces': total_pcs,
                'secondary_metric_label': 'تفصيل القطع',
                'secondary_metric_value': ' • '.join(part_metrics),
                'operations_count': ops_count,
                'operators_list': bucket['workshops'],
                'details_list': [
                    {
                        'id': rec.id,
                        'model_code': rec.model.model_code,
                        'piece_label': rec.piece_label or rec.get_piece_type_display(),
                        'workshop': rec.workshop_name,
                        'pieces': rec.pieces_count,
                        'expected_date': str(rec.expected_delivery_date) if rec.expected_delivery_date else '',
                        'status': rec.status,
                        'notes': rec.notes or ''
                    }
                    for rec in bucket['records'][:30]
                ]
            })

            summary['total_pieces'] += total_pcs
            summary['total_operations'] += ops_count

        summary['total_models'] = len(all_models_set)

    # Calculate average
    if len(results) > 0:
        summary['avg_pieces_per_period'] = round(summary['total_pieces'] / len(results))

    return {
        'section': section,
        'period': period,
        'summary': summary,
        'time_buckets': results,
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M')
    }


# ===========================================================================
# Reports & Statistics v2 — تبويبات التقارير الثلاثة الجديدة
# (الموديلات حسب المقاس / الإنتاج والسرعة / المشاكل والعجز)
# ===========================================================================

# تصنيفات الجنس: المؤنث يُحسب "بناتي" وما عداه "ولادي".
_GIRLS_TOKENS = ('بنات', 'حريمي', 'نسائي', 'بناتي')


def _normalize_gender(model_type):
    value = (model_type or '').strip()
    if not value:
        return 'boys'
    if any(token in value for token in _GIRLS_TOKENS):
        return 'girls'
    return 'boys'


# فلتر التكوين في الواجهة: "قطعة واحدة" تشمل تيشيرت فقط + بنطلون فقط.
# كما تدعم مفاتيح التكوين المفردة (تيشيرت فقط / بنطلون فقط) حتى يعمل كارت
# "التكوين" في التقارير كفلتر تفاعلي مباشر على كل صف.
COMPOSITION_FILTER_MAP = {
    'one_piece': ['tshirt_only', 'pants_only'],
    'tshirt_only': ['tshirt_only'],
    'pants_only': ['pants_only'],
    'two_pieces': ['two_pieces'],
    'three_pieces': ['three_pieces'],
}

GARMENT_COMPOSITION_LABELS = dict(GARMENT_COMPOSITION_CHOICES)

# مفاتيح القطع (تدعم العربية والإنجليزية المخزنة في garment_parts).
PART_KEY_ALIASES = {
    'shirt': 'shirt', 'تيشرت': 'shirt', 'تيشيرت': 'shirt', 'تي شيرت': 'shirt',
    'pants': 'pants', 'بنطلون': 'pants', 'بنطال': 'pants',
    'jacket': 'jacket', 'جاكيت': 'jacket', 'جاكيتة': 'jacket',
    'single': 'single', 'قطعة واحدة': 'single', 'قطعة واحدة / كامل': 'single',
}

PART_LABELS = dict(PART_TYPE_CHOICES)


def _model_parts(model):
    """يعيد قائمة قطع الموديل بمفاتيح موحّدة (shirt / pants / jacket)."""
    raw = model.garment_parts if isinstance(model.garment_parts, list) else []
    parts = []
    for item in raw:
        text = str(item).strip()
        key = PART_KEY_ALIASES.get(text.lower()) or PART_KEY_ALIASES.get(text)
        if key and key not in parts:
            parts.append(key)
    if parts:
        return parts
    composition = model.garment_composition or 'two_pieces'
    return list(COMPOSITION_TO_PARTS.get(composition, ['shirt']))


STATUS_TO_COARSE_STAGE = {
    'مرحلة التصميم': 'design', 'تصميم': 'design',
    'في القص': 'cutting', 'جاري القص': 'cutting',
    'العد قبل الطباعة': 'qc_before_print', 'فرز قبل الطباعة': 'qc_before_print',
    'فرز وكنترول': 'qc_before_print',
    'جاهز للطباعة / التجميع': 'printing', 'جاهز للمطبعة': 'printing',
    'مرسل للمطبعة': 'printing', 'في المطبعة': 'printing',
    'العد بعد الطباعة': 'qc_after_print',
    'في قسم المكن': 'sewing',
    'العد بعد المكن': 'qc_after_sewing',
    'في التشطيب': 'finishing',
    'في المكواة': 'ironing',
    'في التعبئة والتغليف': 'packaging',
    'جاهز للدَست': 'dest',
    'مخزن الإنتاج التام': 'completed', 'مكتمل الإنتاج': 'completed',
}

COARSE_STAGE_LABELS = [
    ('design', 'التصميم'),
    ('cutting', 'القص'),
    ('qc_before_print', 'العد قبل الطباعة'),
    ('printing', 'المطابع والتطريز'),
    ('qc_after_print', 'العد بعد الطباعة'),
    ('sewing', 'المكن والخياطة'),
    ('qc_after_sewing', 'العد بعد المكن'),
    ('finishing', 'التشطيب'),
    ('ironing', 'المكواة'),
    ('packaging', 'التعبئة والتغليف'),
    ('dest', 'الدَست'),
    ('completed', 'مخزن الإنتاج التام'),
]
COARSE_STAGE_LABEL_MAP = dict(COARSE_STAGE_LABELS)


def _coarse_stage(status):
    value = (status or '').strip()
    if value in STATUS_TO_COARSE_STAGE:
        return STATUS_TO_COARSE_STAGE[value]
    if not value:
        return 'design'
    tokens = [
        ('بعد المكن', 'qc_after_sewing'),
        ('بعد الطباعة', 'qc_after_print'),
        ('قبل الطباعة', 'qc_before_print'),
        ('تصميم', 'design'),
        ('قص', 'cutting'),
        ('مطبعة', 'printing'),
        ('مكن', 'sewing'),
        ('تشطيب', 'finishing'),
        ('مكواة', 'ironing'),
        ('تعبئة', 'packaging'),
        ('دَست', 'dest'),
        ('مكتمل', 'completed'),
        ('انتاج التام', 'completed'),
    ]
    for token, key in tokens:
        if token in value:
            return key
    return 'design'


def _parse_iso_date(value):
    if not value:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return datetime.strptime(str(value)[:10], '%Y-%m-%d').date()
    except (TypeError, ValueError):
        return None


def _to_int(value):
    try:
        return max(0, int(float(value or 0)))
    except (TypeError, ValueError):
        return 0


def _size_sort_key(bucket):
    name = bucket.get('size_name') or ''
    numbers = [int(n) for n in re.findall(r'\d+', name)]
    if numbers:
        return (0, numbers, name)
    return (1, [999999], name)


def _model_part_good_pieces(model, part_type):
    """أفضل عدد سليم متاح للقطعة (يُستخدم في التشطيب/المكواة حيث لا يوجد عد قطع)."""
    part = (part_type or '').strip()
    value = 0
    if part == 'shirt':
        value = model.qc_shirt_pieces
    elif part == 'pants':
        value = model.qc_pants_pieces
    elif part == 'jacket':
        value = model.qc_jacket_pieces
    elif part == 'single':
        value = (model.qc_shirt_pieces or 0) + (model.qc_pants_pieces or 0) + (model.qc_jacket_pieces or 0)
    if not value:
        value = model.count_after_sewing or model.total_cut_pieces or 0
    return int(value or 0)


def _model_total_good_pieces(model):
    """الأطقم التامة للموديل (أقل قطعة بين أجزاء الطقم مطروحاً منها قطع عينة التصوير المعلقة)."""
    from .services_pipeline import model_part_summary
    summary = model_part_summary(model)
    sets = int(summary.get('finished_good_sets') or 0)
    if sets > 0 or int(summary.get('photography_outstanding_qty') or 0) > 0:
        return sets
    return int(summary.get('completed_sets') or model.total_cut_pieces or 0)


def _current_good_pieces(model):
    """العدد السليم الحالي للموديل كأطقم مكتملة (min(parts) - photography_outstanding_qty)."""
    from .services_pipeline import model_part_summary
    stage = _coarse_stage(model.status)
    if stage in ('design', 'cutting'):
        return int(model.total_cut_pieces or 0)

    parts = [p for p in _model_parts(model) if p in ('shirt', 'pants', 'jacket')]
    is_legacy = not (model.garment_parts or [])
    if not is_legacy:
        summary = model_part_summary(model)
        if stage in ('qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dest', 'completed'):
            return int(summary.get('finished_good_sets') or 0)

    per_part = [int(getattr(model, f'qc_{p}_pieces', 0) or 0) for p in parts]
    if parts and any(per_part):
        if is_legacy:
            return sum(per_part)
        positive = [value for value in per_part if value > 0]
        return min(positive) if positive else sum(per_part)

    if stage in ('qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dest', 'completed'):
        value = model.count_after_sewing
        if not value:
            value = (model.qc_shirt_pieces or 0) + (model.qc_pants_pieces or 0) + (model.qc_jacket_pieces or 0)
    elif stage in ('sewing', 'qc_after_print', 'qc_before_print', 'printing'):
        value = model.count_after_print or model.count_before_print
    else:
        value = model.count_after_print or model.count_before_print or model.total_cut_pieces
    return int(value or 0)


COARSE_STAGE_RANK = {key: idx for idx, (key, _lbl) in enumerate(COARSE_STAGE_LABELS)}

MILESTONE_DEFS = [
    ('design', 'التصميم'),
    ('cut', 'اتقص بالفعل'),
    ('printed', 'اتطبع بالفعل'),
    ('sewn', 'اتخيط بالفعل'),
    ('dozens', 'اتدست / الإنتاج التام'),
]
MILESTONE_KEYS = {k for k, _ in MILESTONE_DEFS}


def _compute_models_milestone_flags(rows):
    """
    يحسب إنجاز المراحل التراكمية الخمس لكل موديل (legacy + custom dynamic routing)
    باستعلامات مجمّعة فقط (بدون N+1):
      - design: دائماً True
      - cut: أتم القص أو خرج منه أو له قطع مقصوصة مسجلة
      - printed: (print_applicable, print_done) — لا يعاقب الموديلات التي ليس بها طباعة
      - sewn: أتم الخياطة (خرج من المكن)
      - dozens: دخل الدَست أو مخزن الإنتاج التام
    """
    model_ids = [r['id'] for r in rows]
    flags = {}
    if not model_ids:
        return flags

    cut_model_ids = set()
    print_stats = defaultdict(lambda: {'total': 0, 'received': 0})
    qc_stages = defaultdict(set)
    sewing_stats = defaultdict(lambda: {'total': 0, 'received': 0})
    dozen_run_ids = set()
    finished_goods_ids = set()
    dest_asm_ids = set()
    print_skipped_ids = set()
    routing_pieces_by_model = defaultdict(list)

    custom_model_ids = [r['id'] for r in rows if (r.get('routing_mode') or 'legacy') == 'custom']

    for chunk in _chunked(model_ids):
        cut_model_ids.update(
            CuttingRecord.objects.filter(
                model_id__in=chunk, is_sub_cut=False, pieces_count__gt=0
            ).values_list('model_id', flat=True).distinct()
        )
        for pd in PrintDispatch.objects.filter(model_id__in=chunk).values('model_id', 'status', 'received_pieces'):
            st = print_stats[pd['model_id']]
            st['total'] += 1
            if pd['status'] in RECEIVED_DISPATCH_STATUSES or int(pd['received_pieces'] or 0) > 0:
                st['received'] += 1
        for qr in QCRecord.objects.filter(model_id__in=chunk).values('model_id', 'stage').distinct():
            qc_stages[qr['model_id']].add(qr['stage'])
        for sd in SewingDispatch.objects.filter(model_id__in=chunk).values('model_id', 'status', 'received_pieces'):
            st = sewing_stats[sd['model_id']]
            st['total'] += 1
            if sd['status'] in RECEIVED_DISPATCH_STATUSES or int(sd['received_pieces'] or 0) > 0:
                st['received'] += 1
        dozen_run_ids.update(
            DozenProductionRun.objects.filter(model_id__in=chunk).values_list('model_id', flat=True)
        )
        finished_goods_ids.update(
            FinishedGoodsStock.objects.filter(
                model_id__in=chunk, total_received_pieces__gt=0
            ).values_list('model_id', flat=True)
        )
        dest_asm_ids.update(
            AssemblyStageRecord.objects.filter(
                model_id__in=chunk, stage='dest'
            ).values_list('model_id', flat=True)
        )
        for tl in ModelTimeline.objects.filter(
            model_id__in=chunk, stage='المطابع والتطريز'
        ).values('model_id', 'details'):
            det = tl.get('details')
            if isinstance(det, dict) and det.get('phase_type') == 'printing_skipped':
                print_skipped_ids.add(tl['model_id'])

    if custom_model_ids:
        pieces_qs = ModelRoutingPiece.objects.filter(
            model_item_id__in=custom_model_ids
        ).prefetch_related('steps')
        for piece in pieces_qs:
            steps = sorted(list(piece.steps.all()), key=lambda s: s.step_index)
            routing_pieces_by_model[piece.model_item_id].append((piece, steps))

    for row in rows:
        mid = row['id']
        stage_key = _coarse_stage(row.get('status'))
        stage_rank = COARSE_STAGE_RANK.get(stage_key, 0)
        is_custom = (row.get('routing_mode') or 'legacy') == 'custom'
        pieces_info = routing_pieces_by_model.get(mid, []) if is_custom else []
        total_cut = int(row.get('total_cut_pieces') or 0)
        has_cut_output = total_cut > 0 or (mid in cut_model_ids) or bool((row.get('cut_at') or '').strip())
        p_stat = print_stats.get(mid)
        s_stat = sewing_stats.get(mid)
        qc_set = qc_stages.get(mid, set())
        part_stages = row.get('part_stages') if isinstance(row.get('part_stages'), dict) else {}

        # 1) اتقص بالفعل
        if pieces_info:
            cutting_pieces = [
                (pc, max(s.step_index for s in stps if s.stage_key == 'cutting'))
                for pc, stps in pieces_info
                if any(s.stage_key == 'cutting' for s in stps)
            ]
            exited_cutting = bool(cutting_pieces) and all(
                int(pc.current_step_index or 1) > max_idx for pc, max_idx in cutting_pieces
            )
            cut_done = exited_cutting or stage_rank >= 2 or has_cut_output
        else:
            cut_done = stage_rank >= 2 or has_cut_output

        # 2) اتطبع بالفعل (Dynamic Routing Aware)
        if pieces_info:
            print_pieces = [
                (pc, max(s.step_index for s in stps if s.stage_key == 'printing'))
                for pc, stps in pieces_info
                if any(s.stage_key == 'printing' for s in stps)
            ]
            print_applicable = len(print_pieces) > 0
            if print_applicable:
                all_past_print = all(
                    int(pc.current_step_index or 1) > max_idx for pc, max_idx in print_pieces
                )
                all_print_received = bool(
                    p_stat and p_stat['total'] > 0 and p_stat['received'] >= p_stat['total']
                )
                print_done = all_past_print or (all_print_received and stage_rank >= 4)
            else:
                print_done = False
        else:
            has_print_dispatches = bool(p_stat and p_stat['total'] > 0)
            has_print_evidence = (
                has_print_dispatches
                or ('after_print' in qc_set)
                or int(row.get('count_after_print') or 0) > 0
                or bool((row.get('print_house') or '').strip())
                or bool((row.get('print_marker_url') or '').strip())
            )
            explicitly_skipped = (mid in print_skipped_ids) and not has_print_dispatches
            passed_without_print = (stage_rank >= 5) and not has_print_evidence
            print_applicable = not (explicitly_skipped or passed_without_print)
            if print_applicable:
                all_print_received = bool(
                    has_print_dispatches and p_stat['received'] >= p_stat['total']
                )
                print_done = (
                    stage_rank >= 4
                    or all_print_received
                    or ('after_print' in qc_set)
                    or int(row.get('count_after_print') or 0) > 0
                )
            else:
                print_done = False

        # 3) اتخيط بالفعل
        if pieces_info:
            sewing_pieces = [
                (pc, max(s.step_index for s in stps if s.stage_key == 'sewing'))
                for pc, stps in pieces_info
                if any(s.stage_key == 'sewing' for s in stps)
            ]
            if sewing_pieces:
                all_past_sewing = all(
                    int(pc.current_step_index or 1) > max_idx for pc, max_idx in sewing_pieces
                )
                sewn_done = all_past_sewing or stage_rank >= 6
            else:
                sewn_done = stage_rank >= 6
        else:
            all_sew_received = bool(
                s_stat and s_stat['total'] > 0 and s_stat['received'] >= s_stat['total']
            )
            post_sew_keys = {'qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dest', 'completed'}
            part_stages_past_sew = bool(part_stages) and all(
                str(st or '') in post_sew_keys for st in part_stages.values()
            )
            sewn_done = (
                stage_rank >= 6
                or ('after_sewing' in qc_set)
                or int(row.get('count_after_sewing') or 0) > 0
                or all_sew_received
                or part_stages_past_sew
            )

        # 4) اتدست / الإنتاج التام
        dozens_done = (
            stage_rank >= 10
            or (mid in dozen_run_ids)
            or (mid in finished_goods_ids)
            or (mid in dest_asm_ids)
        )

        flags[mid] = {
            'design': True,
            'cut': bool(cut_done),
            'print_applicable': bool(print_applicable),
            'printed': bool(print_applicable and print_done),
            'sewn': bool(sewn_done),
            'dozens': bool(dozens_done),
        }

    return flags


def _resolve_models_period(period, date_from=None, date_to=None):
    """يحسب نطاق التواريخ لفلاتر تبويب توزيع الموديلات (كل الوقت / الشهر الحالي / آخر 30 يوم / مخصص)."""
    today = date.today()
    clean = str(period or '').strip().lower()
    if clean == 'this_month':
        return today.replace(day=1), today, 'this_month'
    if clean in ('30d', 'last_30_days'):
        return today - timedelta(days=29), today, '30d'
    if clean == 'custom':
        start = _parse_iso_date(date_from)
        end = _parse_iso_date(date_to)
        if start and end and end < start:
            start, end = end, start
        return start, end, 'custom'
    start = _parse_iso_date(date_from)
    end = _parse_iso_date(date_to)
    if start or end:
        if start and end and end < start:
            start, end = end, start
        return start, end, 'custom'
    return None, None, 'all'


def get_models_report(
    metric='models',
    date_from=None,
    date_to=None,
    composition=None,
    model_type=None,
    stage=None,
    brand_id=None,
    period=None,
    milestone=None,
    size_id=None,
    gender=None,
):
    """
    تبويب "توزيع الموديلات":
    - يجمع الموديلات على فئات المقاسات (SizeDef) مع فصل ولادي/بناتي.
    - يحسب 5 محطات إنجاز تراكمية (التصميم / اتقص بالفعل / اتطبع بالفعل مع وعي بخط السير الديناميكي /
      اتخيط بالفعل / اتدست والإنتاج التام) مع إمكانية الفلترة التفاعلية بها.
    - يدعم فلاتر البراند (FactoryBrand) والفترة الزمنية والتكوين ونوع الموديل والـ drill-down.
    """
    start, end, resolved_period = _resolve_models_period(period, date_from, date_to)
    brand_obj, brand_found = _resolve_brand_filter(brand_id)
    active_milestone = str(milestone or 'design').strip().lower()
    if active_milestone not in MILESTONE_KEYS:
        active_milestone = 'design'

    # الموديلات المحذوفة (حذفاً ناعماً) لا تظهر في أي تقرير.
    qs = ModelItem.objects.filter(is_deleted=False).select_related('factory')
    if brand_id and str(brand_id).strip().lower() not in ('all', 'null', 'none'):
        if brand_found and brand_obj is not None:
            qs = qs.filter(factory_id=brand_obj.pk)
        else:
            qs = qs.none()
    if start:
        qs = qs.filter(created_at__date__gte=start)
    if end:
        qs = qs.filter(created_at__date__lte=end)
    if model_type:
        qs = qs.filter(model_type=model_type)

    rows = list(qs.values(
        'id', 'client_id', 'model_code', 'image',
        'size_category_id', 'model_type', 'status',
        'total_cut_pieces', 'garment_composition',
        'routing_mode', 'cut_at', 'print_house', 'print_marker_url',
        'count_after_print', 'count_after_sewing', 'part_stages',
        'factory_id', 'factory__client_id', 'factory__name',
    ))

    milestone_flags = _compute_models_milestone_flags(rows)
    comps = COMPOSITION_FILTER_MAP.get(composition) if composition else None

    def _matches_composition(row):
        if not comps:
            return True
        return (row.get('garment_composition') or 'two_pieces') in comps

    def _matches_stage(row):
        if not stage:
            return True
        return _coarse_stage(row.get('status')) == stage

    def _matches_milestone(row):
        if active_milestone == 'design':
            return True
        mflags = milestone_flags.get(row['id'], {})
        return bool(mflags.get(active_milestone, False))

    # أساس المحطات والمراحل: بعد فلاتر البراند/التاريخ/النوع/التكوين (بدون فلتر المحطة حتى تظل جميع المحطات مرئية).
    milestone_base_rows = [r for r in rows if _matches_composition(r) and _matches_stage(r)]
    stage_rows = [r for r in rows if _matches_composition(r)]
    comp_rows = [r for r in rows if _matches_stage(r) and _matches_milestone(r)]
    filtered_rows = [
        r for r in rows
        if _matches_composition(r) and _matches_stage(r) and _matches_milestone(r)
    ]

    # حساب الـ 5 محطات إنجاز تراكمية
    total_base = len(milestone_base_rows)
    cut_count = sum(1 for r in milestone_base_rows if milestone_flags.get(r['id'], {}).get('cut'))
    print_applicable_count = sum(
        1 for r in milestone_base_rows if milestone_flags.get(r['id'], {}).get('print_applicable')
    )
    printed_count = sum(1 for r in milestone_base_rows if milestone_flags.get(r['id'], {}).get('printed'))
    sewn_count = sum(1 for r in milestone_base_rows if milestone_flags.get(r['id'], {}).get('sewn'))
    dozens_count = sum(1 for r in milestone_base_rows if milestone_flags.get(r['id'], {}).get('dozens'))

    def _mpct(num, denom):
        return round((num / denom) * 100) if denom > 0 else 0

    milestones = [
        {
            'key': 'design',
            'label': 'التصميم',
            'completed_count': total_base,
            'applicable_count': total_base,
            'total_models': total_base,
            'percent': 100 if total_base > 0 else 0,
        },
        {
            'key': 'cut',
            'label': 'اتقص بالفعل',
            'completed_count': cut_count,
            'applicable_count': total_base,
            'total_models': total_base,
            'percent': _mpct(cut_count, total_base),
        },
        {
            'key': 'printed',
            'label': 'اتطبع بالفعل',
            'completed_count': printed_count,
            'applicable_count': print_applicable_count,
            'total_models': total_base,
            'percent': _mpct(printed_count, print_applicable_count),
        },
        {
            'key': 'sewn',
            'label': 'اتخيط بالفعل',
            'completed_count': sewn_count,
            'applicable_count': total_base,
            'total_models': total_base,
            'percent': _mpct(sewn_count, total_base),
        },
        {
            'key': 'dozens',
            'label': 'اتدست / الإنتاج التام',
            'completed_count': dozens_count,
            'applicable_count': total_base,
            'total_models': total_base,
            'percent': _mpct(dozens_count, total_base),
        },
    ]

    # فئة المقاس تُخزَّن في الموديل بالمعرف الخارجي (client_id) بينما قد يقارن
    # التقرير بالمعرف الداخلي (pk)؛ لذا نفهرس الفئتين معاً حتى لا تسقط الفئات
    # الحقيقية في خانة "بدون فئة مقاس".
    size_defs = {}
    for item in SizeDef.objects.all():
        size_defs[str(item.id)] = item
        if item.client_id:
            size_defs[str(item.client_id)] = item
    buckets = {}

    def _bucket(key, name, values):
        if key not in buckets:
            buckets[key] = {
                'size_id': key,
                'size_name': name,
                'size_values': values,
                'boys_models': 0,
                'girls_models': 0,
                'boys_pieces': 0,
                'girls_pieces': 0,
            }
        return buckets[key]

    for row in filtered_rows:
        size_key = str(row.get('size_category_id') or '')
        size_obj = size_defs.get(size_key)
        canonical_size_id = (size_obj.client_id or str(size_obj.id)) if size_obj else '__none__'
        if size_obj:
            bucket = _bucket(canonical_size_id, size_obj.name, size_obj.values)
        else:
            bucket = _bucket('__none__', 'بدون فئة مقاس', '')
        row_gender = _normalize_gender(row.get('model_type'))
        pieces = int(row.get('total_cut_pieces') or 0)
        if row_gender == 'girls':
            bucket['girls_models'] += 1
            bucket['girls_pieces'] += pieces
        else:
            bucket['boys_models'] += 1
            bucket['boys_pieces'] += pieces

    size_categories = sorted(buckets.values(), key=_size_sort_key)

    for bucket in size_categories:
        bucket['boys_value'] = bucket['boys_pieces'] if metric == 'pieces' else bucket['boys_models']
        bucket['girls_value'] = bucket['girls_pieces'] if metric == 'pieces' else bucket['girls_models']
        bucket['total_models'] = bucket['boys_models'] + bucket['girls_models']
        bucket['total_pieces'] = bucket['boys_pieces'] + bucket['girls_pieces']

    composition_breakdown = []
    for comp_key, comp_label in GARMENT_COMPOSITION_CHOICES:
        members = [r for r in comp_rows if (r.get('garment_composition') or 'two_pieces') == comp_key]
        composition_breakdown.append({
            'key': comp_key,
            'label': comp_label,
            'models_count': len(members),
            'pieces_count': sum(int(r.get('total_cut_pieces') or 0) for r in members),
        })

    stage_counts = {}
    for row in stage_rows:
        stage_bucket = _coarse_stage(row.get('status'))
        stage_counts[stage_bucket] = stage_counts.get(stage_bucket, 0) + 1
    # الإبقاء على stage_breakdown الـ 12 للتوافقية الخلفية مع أي اختبارات أو روابط سابقة.
    stage_breakdown = [
        {'key': key, 'label': label, 'models_count': stage_counts.get(key, 0)}
        for key, label in COARSE_STAGE_LABELS
    ]

    clean_size_filter = str(size_id or '').strip()
    clean_gender_filter = str(gender or '').strip().lower()

    filtered_models = []
    for row in filtered_rows:
        stage_key = _coarse_stage(row.get('status'))
        size_key = str(row.get('size_category_id') or '')
        size_obj = size_defs.get(size_key)
        canonical_size_id = (size_obj.client_id or str(size_obj.id)) if size_obj else '__none__'
        row_gender = _normalize_gender(row.get('model_type'))
        if clean_size_filter and canonical_size_id != clean_size_filter and size_key != clean_size_filter:
            continue
        if clean_gender_filter in ('boys', 'girls') and row_gender != clean_gender_filter:
            continue
        comp_key = row.get('garment_composition') or 'two_pieces'
        filtered_models.append({
            'model_id': row.get('id'),
            'client_id': row.get('client_id') or str(row.get('id') or ''),
            'model_code': row.get('model_code') or '',
            'model_type': row.get('model_type') or '',
            'gender': row_gender,
            'image': row.get('image') or '',
            'brand_id': row.get('factory__client_id') or (str(row['factory_id']) if row.get('factory_id') else ''),
            'brand_name': row.get('factory__name') or '',
            'size_id': canonical_size_id,
            'size_category': size_obj.name if size_obj else 'بدون فئة مقاس',
            'garment_composition': comp_key,
            'composition_label': GARMENT_COMPOSITION_LABELS.get(comp_key, ''),
            'status': row.get('status') or '',
            'stage': stage_key,
            'stage_label': COARSE_STAGE_LABEL_MAP.get(stage_key, row.get('status') or ''),
            'routing_mode': row.get('routing_mode') or 'legacy',
            'cut_pieces': int(row.get('total_cut_pieces') or 0),
        })
    filtered_models.sort(key=lambda item: (-item['cut_pieces'], item['model_code']))

    model_types = list(
        ModelItem.objects.filter(is_deleted=False)
        .exclude(model_type__isnull=True).exclude(model_type='')
        .values_list('model_type', flat=True).distinct().order_by('model_type')
    )
    brands = [
        {
            'id': b.client_id or str(b.id),
            'pk': b.id,
            'name': b.name,
        }
        for b in FactoryBrand.objects.filter(is_active=True).order_by('name', 'id')
    ]

    totals = {
        'models': len(filtered_rows),
        'boys_models': sum(b['boys_models'] for b in size_categories),
        'girls_models': sum(b['girls_models'] for b in size_categories),
        'pieces': sum(int(r.get('total_cut_pieces') or 0) for r in filtered_rows),
        'boys_pieces': sum(b['boys_pieces'] for b in size_categories),
        'girls_pieces': sum(b['girls_pieces'] for b in size_categories),
        'size_categories': len([b for b in size_categories if b['size_id'] != '__none__']),
    }

    return {
        'metric': 'pieces' if metric == 'pieces' else 'models',
        'period': resolved_period,
        'date_from': start.isoformat() if start else '',
        'date_to': end.isoformat() if end else '',
        'brand_id': (brand_obj.client_id or str(brand_obj.id)) if brand_obj else '',
        'brand_name': brand_obj.name if brand_obj else '',
        'brands': brands,
        'composition_filter': composition or '',
        'model_type_filter': model_type or '',
        'stage_filter': stage or '',
        'active_stage': stage or '',
        'active_milestone': active_milestone,
        'milestones': milestones,
        'size_categories': size_categories,
        'composition_breakdown': composition_breakdown,
        'stage_breakdown': stage_breakdown,
        'model_types': model_types,
        'filtered_models': filtered_models,
        'totals': totals,
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


# ---------------------------------------------------------------------------
# تبويب الإنتاج والسرعة — أقسام المصنع والتارجت
# ---------------------------------------------------------------------------

DEPARTMENT_DEFS = [
    {'key': 'cutting', 'label': 'القص', 'icon': '✂️', 'color': '#6366F1'},
    {'key': 'printing', 'label': 'المطابع والتطريز', 'icon': '🖨️', 'color': '#3B82F6'},
    {'key': 'qc', 'label': 'الفرز والجودة', 'icon': '🔍', 'color': '#10B981'},
    {'key': 'sewing', 'label': 'المكن', 'icon': '🧵', 'color': '#F59E0B'},
    {'key': 'finishing', 'label': 'التشطيب', 'icon': '✨', 'color': '#8B5CF6'},
    {'key': 'ironing', 'label': 'المكواة', 'icon': '🔥', 'color': '#EF4444'},
    {'key': 'packaging', 'label': 'التعبئة والدَست', 'icon': '📦', 'color': '#0EA5E9'},
]
DEPARTMENT_KEYS = {item['key'] for item in DEPARTMENT_DEFS}


def _resolve_report_period(period, date_from=None, date_to=None):
    today = date.today()
    key = (period or 'today').strip().lower()
    if key in ('day', 'today', 'daily'):
        start = end = today
        key = 'today'
    elif key in ('week', 'weekly'):
        start = today - timedelta(days=today.weekday())
        end = start + timedelta(days=6)
        key = 'week'
    elif key in ('month', 'monthly'):
        start = today.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        key = 'month'
    elif key == 'custom':
        start = _parse_iso_date(date_from) or today.replace(day=1)
        end = _parse_iso_date(date_to) or today
    else:
        start = end = today
        key = 'today'
    if end < start:
        start, end = end, start
    days = max(1, (end - start).days + 1)
    return start, end, days, key


def _previous_period(start, end):
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=max(0, days - 1))
    return prev_start, prev_end


def _period_label(start, end, period_key):
    if start == end:
        return format_arabic_period_label(start, 'daily')
    if period_key == 'month':
        return format_arabic_period_label(start, 'monthly')
    return f"من {start.day}/{start.month}/{start.year} إلى {end.day}/{end.month}/{end.year}"


def _daily_pieces(qs, date_field, pieces_field, start, end, is_datetime):
    """تجميع القطع والموديلات يومياً + الإجمالي خلال الفترة."""
    if is_datetime:
        filtered = qs.filter(**{f'{date_field}__date__range': (start, end)})
        grouped = (
            filtered.annotate(_day=TruncDate(date_field))
            .values('_day').annotate(pieces=Sum(pieces_field)).order_by('_day')
        )
    else:
        filtered = qs.filter(**{f'{date_field}__range': (start, end)})
        grouped = (
            filtered.values(date_field).annotate(pieces=Sum(pieces_field)).order_by(date_field)
        )
    daily = {}
    total = 0
    for row in grouped:
        day = row['_day'] if is_datetime else row[date_field]
        day_key = day.isoformat() if hasattr(day, 'isoformat') else str(day)
        qty = int(row.get('pieces') or 0)
        daily[day_key] = daily.get(day_key, 0) + qty
        total += qty
    models_total = filtered.values('model').distinct().count()
    return total, models_total, daily


def _assembly_like_aggregate(qs, start, end, piece_fn, date_field='actual_exit_date', dedupe_by_model=False):
    """تجميع أقسام لا تحمل عدد قطع (التشطيب / المكواة / التعبئة)."""
    records = list(qs.filter(**{f'{date_field}__range': (start, end)}).select_related('model'))
    if dedupe_by_model:
        # منع العد المزدوج للموديل الواحد بين مرحلتي التعبئة والدَست في نفس الفترة
        # (نفضّل سجل التعبئة الأساسي إن وُجد، وإلا الدَست).
        by_model = {}
        for rec in records:
            existing = by_model.get(rec.model_id)
            if existing is None or (getattr(existing, 'stage', '') == 'dest' and getattr(rec, 'stage', '') == 'packaging'):
                by_model[rec.model_id] = rec
        records = list(by_model.values())
    daily = {}
    model_ids = set()
    total = 0
    for record in records:
        pieces = int(piece_fn(record) or 0)
        total += pieces
        model_ids.add(record.model_id)
        day = getattr(record, date_field, None)
        if day:
            day_key = day.isoformat() if hasattr(day, 'isoformat') else str(day)
            daily[day_key] = daily.get(day_key, 0) + pieces
    return total, len(model_ids), daily


def _build_daily_series(start, end, daily_map, daily_target=0):
    series = []
    cursor = start
    while cursor <= end:
        key = cursor.isoformat()
        series.append({
            'date': key,
            'label': f'{cursor.day}/{cursor.month}',
            'pieces': int(daily_map.get(key, 0)),
            'target': int(daily_target or 0),
        })
        cursor += timedelta(days=1)
    return series


def get_department_targets():
    settings = GlobalSettings.get_solo()
    raw = settings.department_targets if isinstance(settings.department_targets, dict) else {}
    targets = {}
    for dep in DEPARTMENT_DEFS:
        entry = raw.get(dep['key'])
        entry = entry if isinstance(entry, dict) else {}
        targets[dep['key']] = {
            'daily': _to_int(entry.get('daily')),
            'monthly': _to_int(entry.get('monthly')),
        }
    return targets


def save_department_targets(payload):
    if not isinstance(payload, dict):
        raise ValueError('صيغة تارجت الأقسام غير صحيحة.')
    settings = GlobalSettings.get_solo()
    current = settings.department_targets if isinstance(settings.department_targets, dict) else {}
    cleaned = dict(current)
    for key, value in payload.items():
        if key not in DEPARTMENT_KEYS:
            continue
        entry = value if isinstance(value, dict) else {}
        cleaned[key] = {
            'daily': _to_int(entry.get('daily')),
            'monthly': _to_int(entry.get('monthly')),
        }
    settings.department_targets = cleaned
    settings.save(update_fields=['department_targets'])
    return get_department_targets()


def get_production_departments_report(period='today', date_from=None, date_to=None):
    """
    تبويب "الإنتاج والسرعة": أرقام كل قسم خلال الفترة (موديلات/قطع/سرعة يومية)
    مع التارجت اليومي/الشهري ونسبة الإنجاز والمقارنة بالفترة السابقة.
    """
    start, end, days, period_key = _resolve_report_period(period, date_from, date_to)
    today = date.today()
    # المتوسط اليومي يُحسب على الأيام المنقضية فعلياً من الفترة (وليس كامل 30/31 يوماً).
    elapsed_days = max(1, (min(end, today) - start).days + 1) if start <= today else days
    prev_start, prev_end = _previous_period(start, end)
    targets = get_department_targets()

    simple_sources = {
        'cutting': (CuttingRecord.objects.filter(is_sub_cut=False, model__is_deleted=False), 'created_at', 'pieces_count', True),
        'printing': (PrintDispatch.objects.filter(model__is_deleted=False), 'dispatch_date', 'pieces_count', False),
        'qc': (QCRecord.objects.filter(model__is_deleted=False), 'created_at', 'counted_pieces', True),
        'sewing': (SewingDispatch.objects.filter(model__is_deleted=False), 'dispatched_date', 'pieces_count', False),
    }

    departments = []
    for dep in DEPARTMENT_DEFS:
        key = dep['key']
        if key in simple_sources:
            qs, date_field, pieces_field, is_datetime = simple_sources[key]
            pieces, models_count, daily_map = _daily_pieces(
                qs, date_field, pieces_field, start, end, is_datetime
            )
            previous_pieces, _, _ = _daily_pieces(
                qs, date_field, pieces_field, prev_start, prev_end, is_datetime
            )
        elif key == 'finishing':
            finishing_qs = FinishingRecord.objects.filter(model__is_deleted=False)
            pieces, models_count, daily_map = _assembly_like_aggregate(
                finishing_qs, start, end,
                lambda rec: _model_part_good_pieces(rec.model, rec.part_type),
            )
            previous_pieces, _, _ = _assembly_like_aggregate(
                finishing_qs, prev_start, prev_end,
                lambda rec: _model_part_good_pieces(rec.model, rec.part_type),
            )
        elif key == 'ironing':
            ironing_qs = AssemblyStageRecord.objects.filter(stage='ironing', model__is_deleted=False)
            pieces, models_count, daily_map = _assembly_like_aggregate(
                ironing_qs, start, end,
                lambda rec: _model_part_good_pieces(rec.model, rec.part_type),
            )
            previous_pieces, _, _ = _assembly_like_aggregate(
                ironing_qs, prev_start, prev_end,
                lambda rec: _model_part_good_pieces(rec.model, rec.part_type),
            )
        else:  # packaging + dest (بدون عد مزدوج للموديل الواحد)
            packaging_qs = AssemblyStageRecord.objects.filter(
                stage__in=('packaging', 'dest'),
                model__is_deleted=False,
            )
            pieces, models_count, daily_map = _assembly_like_aggregate(
                packaging_qs, start, end, lambda rec: _model_total_good_pieces(rec.model),
                dedupe_by_model=True,
            )
            previous_pieces, _, _ = _assembly_like_aggregate(
                packaging_qs, prev_start, prev_end, lambda rec: _model_total_good_pieces(rec.model),
                dedupe_by_model=True,
            )

        dep_target = targets.get(key) or {'daily': 0, 'monthly': 0}
        daily_target = dep_target.get('daily', 0)
        monthly_target = dep_target.get('monthly', 0)
        target = monthly_target if period_key == 'month' else daily_target * days
        avg_daily = round(pieces / elapsed_days) if elapsed_days else 0
        progress = round((pieces / target) * 100) if target else 0
        delta = pieces - previous_pieces
        delta_percent = round((delta / previous_pieces) * 100) if previous_pieces else (100 if pieces else 0)

        departments.append({
            **dep,
            'models_count': models_count,
            'pieces_count': pieces,
            'avg_daily': avg_daily,
            'target': target,
            'target_daily': daily_target,
            'target_monthly': monthly_target,
            'progress_percent': progress,
            'previous_pieces': previous_pieces,
            'delta': delta,
            'delta_percent': delta_percent,
            'daily_series': _build_daily_series(start, end, daily_map, daily_target),
        })

    return {
        'period': period_key,
        'period_label': _period_label(start, end, period_key),
        'date_from': start.isoformat(),
        'date_to': end.isoformat(),
        'days': days,
        'departments': departments,
        'targets': targets,
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


# ---------------------------------------------------------------------------
# تبويب الإنتاج والسرعة v3 — مراقبة ديناميكية متعددة الأقسام والوحدات + التثبيت
# ---------------------------------------------------------------------------

VELOCITY_UNIT_PHRASES = {
    'pieces': 'بالقطعة',
    'sets': 'بالطقم',
    'models': 'بالموديل',
    'dozens': 'بالدستة',
}

_ARABIC_MONTHS_SHORT = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
]


def _clean_metric_number(value):
    """يحوّل الأرقام الصحيحة فعلياً إلى int ويحافظ على خانتين عشريتين للكسور فقط."""
    num = float(value or 0)
    if abs(num - round(num)) < 1e-6:
        return int(round(num))
    return round(num, 2)


def _resolve_velocity_period(period, date_from=None, date_to=None):
    today = date.today()
    key = str(period or '30d').strip().lower()
    if key == 'today':
        start = end = today
    elif key in ('7d', 'week', 'last_7_days'):
        key = '7d'
        start = today - timedelta(days=6)
        end = today
    elif key in ('30d', 'last_30_days'):
        key = '30d'
        start = today - timedelta(days=29)
        end = today
    elif key in ('this_month', 'month'):
        key = 'this_month'
        start = today.replace(day=1)
        end = today
    elif key == 'custom':
        start = _parse_iso_date(date_from) or (today - timedelta(days=29))
        end = _parse_iso_date(date_to) or today
    else:
        key = '30d'
        start = today - timedelta(days=29)
        end = today
    if end < start:
        start, end = end, start
    days = max(1, (end - start).days + 1)
    return start, end, days, key


def _resolve_velocity_granularity(granularity, period_key, days):
    clean = str(granularity or '').strip().lower()
    if clean in ('daily', 'weekly', 'monthly'):
        return clean
    if period_key in ('today', '7d', '30d', 'this_month'):
        return 'daily'
    if days <= 45:
        return 'daily'
    if days <= 180:
        return 'weekly'
    return 'monthly'


def _velocity_bucket_keys(start, end, granularity):
    """يعيد قائمة مرتبة تصاعدياً من مفاتيح وتسميات الفترات الزمنية بين start و end."""
    buckets = []
    seen = set()
    if granularity == 'daily':
        cursor = start
        while cursor <= end:
            key = cursor.isoformat()
            buckets.append({
                'key': key,
                'label': f'{cursor.day}/{cursor.month}',
                'full_label': format_arabic_period_label(cursor, 'daily'),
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
                buckets.append({
                    'key': key,
                    'label': f'{cursor.day}/{cursor.month}',
                    'full_label': f'{cursor.day}/{cursor.month} – {w_end.day}/{w_end.month}/{w_end.year}',
                })
            cursor += timedelta(days=7)
        return buckets

    # monthly
    cursor = start.replace(day=1)
    while cursor <= end:
        key = cursor.isoformat()
        if key not in seen:
            seen.add(key)
            m_label = f'{_ARABIC_MONTHS_SHORT[cursor.month - 1]} {cursor.year}'
            buckets.append({
                'key': key,
                'label': m_label,
                'full_label': m_label,
            })
        if cursor.month == 12:
            cursor = cursor.replace(year=cursor.year + 1, month=1, day=1)
        else:
            cursor = cursor.replace(month=cursor.month + 1, day=1)
    return buckets


def _load_model_set_divisors(model_objs):
    """
    يحسب عدد المكونات الأساسية للطقم الواحد لكل موديل (بدون عد مزدوج للقطع الفرعية):
    - legacy: عدد أجزاء الطقم في garment_parts / garment_composition (1، 2، أو 3).
    - custom routing: عدد المجموعات (ModelRoutingGroup) + القطع المنفردة بلا مجموعة (ModelRoutingPiece).
    كما يحسب عدد خانات الطباعة المتوقعة للطقم (لتفادي العد المزدوج عبر الدورات المتعددة والقطع الفرعية).
    """
    divisors = {}
    print_slots = {}
    if not model_objs:
        return divisors, print_slots

    custom_ids = [m.id for m in model_objs if (m.routing_mode or 'legacy') == 'custom']
    legacy_ids = [m.id for m in model_objs if (m.routing_mode or 'legacy') != 'custom']

    groups_count = defaultdict(int)
    standalone_count = defaultdict(int)
    custom_print_steps = defaultdict(int)

    if custom_ids:
        for grp in ModelRoutingGroup.objects.filter(model_item_id__in=custom_ids).values('model_item_id'):
            groups_count[grp['model_item_id']] += 1
        for pc in ModelRoutingPiece.objects.filter(model_item_id__in=custom_ids, group_id__isnull=True).values('model_item_id'):
            standalone_count[pc['model_item_id']] += 1
        for stp in ModelRoutingStep.objects.filter(
            piece__model_item_id__in=custom_ids, stage_key='printing'
        ).values('piece__model_item_id'):
            custom_print_steps[stp['piece__model_item_id']] += 1

    # للموديلات legacy نحسب عدد مجموعات (piece_type, cycle_number) في PrintDispatch كمقام لطباعة الطقم
    legacy_print_pairs = defaultdict(set)
    if legacy_ids:
        for chunk in _chunked(legacy_ids):
            for pd in PrintDispatch.objects.filter(model_id__in=chunk).values(
                'model_id', 'piece_type', 'cycle_number'
            ):
                legacy_print_pairs[pd['model_id']].add((_part_key(pd['piece_type']), int(pd['cycle_number'] or 1)))

    for m in model_objs:
        if (m.routing_mode or 'legacy') == 'custom':
            comp_cnt = groups_count.get(m.id, 0) + standalone_count.get(m.id, 0)
            divisors[m.id] = max(1, comp_cnt if comp_cnt > 0 else len(_model_parts(m)))
            p_cnt = custom_print_steps.get(m.id, 0)
            print_slots[m.id] = max(1, p_cnt)
        else:
            divisors[m.id] = max(1, len(_model_parts(m)))
            print_slots[m.id] = max(1, len(legacy_print_pairs.get(m.id, set())))

    return divisors, print_slots


def _collect_velocity_events(department, start, end, brand_obj=None):
    """
    يجمع الأحداث الإنتاجية الخام لقسم معيّن خلال [start, end] مع حساب دقيق لكل من
    pieces / sets / dozens بدون عد مزدوج وبدون استعلامات N+1.
    """
    events = []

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
            pieces = int(rec.pieces_count or 0)
            div = divisors.get(rec.model_id, 1)
            sets_val = pieces / float(div)
            actor = ' / '.join([x for x in [rec.cutter_name, rec.spreader_name] if x]) or 'قسم القص'
            if rec.routing_group_id:
                part_label = rec.routing_group.name
            elif rec.routing_piece_id:
                part_label = rec.routing_piece.name
            else:
                part_label = PART_LABELS.get(_part_key(rec.part_type), rec.part_type or '')
            events.append({
                'id': f'cut-{rec.id}',
                'date': ev_date,
                'model': rec.model,
                'workshop_or_actor': actor,
                'part_label': part_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
            })
        return events

    if department == 'printing':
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
            slots = print_slots.get(rec.model_id, 1)
            sets_val = pieces / float(slots)
            actor = (rec.workshop.name if rec.workshop_id else rec.print_house) or 'مطبعة'
            part_label = (
                rec.routing_piece.name
                if rec.routing_piece_id
                else (rec.piece_label or PART_LABELS.get(_part_key(rec.piece_type), rec.piece_type or ''))
            )
            if int(rec.cycle_number or 1) > 1:
                part_label = f'{part_label} (دورة {rec.cycle_number})'
            events.append({
                'id': f'prt-{rec.id}',
                'date': ev_date,
                'model': rec.model,
                'workshop_or_actor': actor,
                'part_label': part_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
            })
        return events

    if department == 'sewing':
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
            div = divisors.get(rec.model_id, 1)
            sets_val = pieces / float(div)
            actor = (rec.workshop.name if rec.workshop_id else rec.workshop_name) or 'ورشة مكن'
            if rec.routing_group_id:
                part_label = rec.routing_group.name
            elif rec.routing_piece_id:
                part_label = rec.routing_piece.name
            else:
                part_label = rec.piece_label or rec.get_piece_type_display() or rec.piece_type or ''
            events.append({
                'id': f'sew-{rec.id}',
                'date': ev_date,
                'model': rec.model,
                'workshop_or_actor': actor,
                'part_label': part_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
            })
        return events

    if department == 'finishing':
        qs = (
            FinishingRecord.objects.filter(
                model__is_deleted=False,
                actual_exit_date__range=(start, end),
            )
            .select_related('model', 'model__factory', 'workshop')
            .order_by('-actual_exit_date', '-id')
        )
        if brand_obj is not None:
            qs = qs.filter(model__factory_id=brand_obj.pk)
        records = list(qs)
        models_map = {r.model_id: r.model for r in records if r.model_id}
        divisors, _ = _load_model_set_divisors(list(models_map.values()))

        for rec in records:
            ev_date = rec.actual_exit_date
            if ev_date is None:
                continue
            pieces = _model_part_good_pieces(rec.model, rec.part_type)
            div = 1 if rec.part_type == 'single' else divisors.get(rec.model_id, 1)
            sets_val = pieces / float(div)
            actor = (rec.workshop.name if rec.workshop_id else rec.vendor_name) or 'قسم التشطيب'
            part_label = rec.piece_label or PART_LABELS.get(_part_key(rec.part_type), rec.part_type or '')
            events.append({
                'id': f'fin-{rec.id}',
                'date': ev_date,
                'model': rec.model,
                'workshop_or_actor': actor,
                'part_label': part_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
            })
        return events

    # dozens (الدَست): المصدر الأساسي DozenProductionLog، واحتياطياً AssemblyStageRecord(stage='dest') للموديلات القديمة بلا دفعات دست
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
        div = divisors.get(m.id, 1)
        pieces_val = packed_sets * div
        dozens_val = packed_sets / 12.0
        actor = (
            (lg.recorded_by.full_name or lg.recorded_by.username)
            if lg.recorded_by_id else 'قسم الدَست'
        )
        events.append({
            'id': f'dlog-{lg.id}',
            'date': ev_date,
            'model': m,
            'workshop_or_actor': actor,
            'part_label': f'{int(lg.dozens_count or 0)} دستة' + (f' + {int(lg.extra_pieces or 0)} ق' if int(lg.extra_pieces or 0) else ''),
            'pieces': pieces_val,
            'sets': float(packed_sets),
            'dozens': dozens_val,
        })

    for rec in legacy_dests:
        ev_date = rec.actual_exit_date
        if ev_date is None:
            continue
        m = rec.model
        packed_sets = int(rec.completed_pieces) if rec.completed_pieces is not None else _model_total_good_pieces(m)
        div = divisors.get(m.id, 1)
        pieces_val = packed_sets * div
        dozens_val = packed_sets / 12.0
        actor = (rec.workshop.name if rec.workshop_id else rec.vendor_name) or 'قسم الدَست'
        events.append({
            'id': f'dest-{rec.id}',
            'date': ev_date,
            'model': m,
            'workshop_or_actor': actor,
            'part_label': 'الدَست والتعبئة',
            'pieces': pieces_val,
            'sets': float(packed_sets),
            'dozens': dozens_val,
        })

    return events


def _aggregate_velocity_total(events, unit):
    if unit == 'models':
        return len({ev['model'].id for ev in events if ev.get('model')})
    if unit == 'sets':
        return _clean_metric_number(sum(ev['sets'] for ev in events))
    if unit == 'dozens':
        return _clean_metric_number(sum(ev['dozens'] for ev in events))
    return int(sum(ev['pieces'] for ev in events))


def format_velocity_monitor_title(department, unit, period, brand_name=''):
    dept_label = VELOCITY_MONITOR_DEPARTMENT_LABELS.get(department, department)
    unit_phrase = VELOCITY_UNIT_PHRASES.get(unit, unit)
    period_label = VELOCITY_MONITOR_PERIOD_LABELS.get(period, period)
    parts = [dept_label, unit_phrase, period_label]
    if brand_name:
        parts.append(brand_name)
    return ' • '.join(parts)


def get_velocity_monitor_report(
    department='cutting',
    unit='pieces',
    period='30d',
    granularity=None,
    date_from=None,
    date_to=None,
    brand_id=None,
):
    """
    نقطة التحليلات المركزية لتبويب «الإنتاج والسرعة» (Dynamic Velocity Monitor):
    تعيد ملخص الفترة (الإجمالي، المتوسط اليومي، الذروة، مقارنة بالفترة السابقة)،
    وسلسلة زمنية مرتّبة تصاعدياً للرسم البياني، وجدول breakdown تفصيلي للـ Drill-down.
    """
    clean_dept = str(department or 'cutting').strip().lower()
    if clean_dept not in VELOCITY_MONITOR_DEPARTMENT_LABELS:
        clean_dept = 'cutting'

    clean_unit = str(unit or 'pieces').strip().lower()
    if clean_unit not in VELOCITY_MONITOR_UNIT_LABELS:
        clean_unit = 'pieces'
    if clean_unit == 'dozens' and clean_dept != 'dozens':
        clean_unit = 'pieces'

    start, end, days, period_key = _resolve_velocity_period(period, date_from, date_to)
    resolved_granularity = _resolve_velocity_granularity(granularity, period_key, days)
    brand_obj, brand_found = _resolve_brand_filter(brand_id)

    today = date.today()
    elapsed_days = max(1, (min(end, today) - start).days + 1) if start <= today else days
    prev_start, prev_end = _previous_period(start, end)

    if brand_id and str(brand_id).strip().lower() not in ('all', 'null', 'none') and not brand_found:
        events = []
        prev_events = []
    else:
        events = _collect_velocity_events(clean_dept, start, end, brand_obj=brand_obj)
        prev_events = _collect_velocity_events(clean_dept, prev_start, prev_end, brand_obj=brand_obj)

    bucket_defs = _velocity_bucket_keys(start, end, resolved_granularity)
    bucket_acc = {
        b['key']: {'value_raw': 0.0, 'model_ids': set()}
        for b in bucket_defs
    }

    breakdown = []
    distinct_model_ids = set()
    for ev in events:
        m = ev['model']
        distinct_model_ids.add(m.id)
        b_date = _record_bucket_date(ev['date'], resolved_granularity)
        b_key = b_date.isoformat() if b_date else ev['date'].isoformat()
        if b_key in bucket_acc:
            bucket_acc[b_key]['model_ids'].add(m.id)
            if clean_unit == 'pieces':
                bucket_acc[b_key]['value_raw'] += ev['pieces']
            elif clean_unit == 'sets':
                bucket_acc[b_key]['value_raw'] += ev['sets']
            elif clean_unit == 'dozens':
                bucket_acc[b_key]['value_raw'] += ev['dozens']

        if clean_unit == 'pieces':
            disp_val = int(ev['pieces'])
        elif clean_unit == 'sets':
            disp_val = _clean_metric_number(ev['sets'])
        elif clean_unit == 'dozens':
            disp_val = _clean_metric_number(ev['dozens'])
        else:
            disp_val = 1

        breakdown.append({
            'id': ev['id'],
            'date': ev['date'].isoformat(),
            'bucket_key': b_key,
            'model_id': m.id,
            'model_client_id': m.client_id or str(m.id),
            'model_code': m.model_code,
            'model_name': m.model_type or '',
            'brand_name': m.factory.name if m.factory_id else '',
            'workshop_or_actor': ev['workshop_or_actor'],
            'part_label': ev['part_label'],
            'pieces': int(ev['pieces']),
            'sets': _clean_metric_number(ev['sets']),
            'dozens': _clean_metric_number(ev['dozens']),
            'display_value': disp_val,
        })

    breakdown.sort(key=lambda r: (r['date'], r['id']), reverse=True)

    series = []
    peak = None
    for b in bucket_defs:
        acc = bucket_acc[b['key']]
        m_cnt = len(acc['model_ids'])
        val = m_cnt if clean_unit == 'models' else _clean_metric_number(acc['value_raw'])
        point = {
            'key': b['key'],
            'label': b['label'],
            'full_label': b['full_label'],
            'value': val,
            'models_count': m_cnt,
        }
        series.append(point)
        if val > 0 and (peak is None or val > peak['value']):
            peak = {
                'bucket_key': b['key'],
                'date_label': b['full_label'],
                'short_label': b['label'],
                'value': val,
            }

    total = _aggregate_velocity_total(events, clean_unit)
    previous_total = _aggregate_velocity_total(prev_events, clean_unit)
    daily_avg = _clean_metric_number(round(float(total) / float(elapsed_days), 1)) if elapsed_days else 0
    if previous_total and float(previous_total) > 0:
        delta_percent = round(((float(total) - float(previous_total)) / float(previous_total)) * 100.0, 1)
    else:
        delta_percent = None

    return {
        'department': clean_dept,
        'department_label': VELOCITY_MONITOR_DEPARTMENT_LABELS.get(clean_dept, clean_dept),
        'unit': clean_unit,
        'unit_label': VELOCITY_MONITOR_UNIT_LABELS.get(clean_unit, clean_unit),
        'unit_phrase': VELOCITY_UNIT_PHRASES.get(clean_unit, clean_unit),
        'period': period_key,
        'period_label': (
            f'من {start.isoformat()} إلى {end.isoformat()}'
            if period_key == 'custom'
            else VELOCITY_MONITOR_PERIOD_LABELS.get(period_key, period_key)
        ),
        'granularity': resolved_granularity,
        'granularity_label': VELOCITY_MONITOR_GRANULARITY_LABELS.get(resolved_granularity, resolved_granularity),
        'date_from': start.isoformat(),
        'date_to': end.isoformat(),
        'brand_id': (brand_obj.client_id or str(brand_obj.id)) if brand_obj else '',
        'brand_name': brand_obj.name if brand_obj else '',
        'summary': {
            'total': total,
            'daily_average': daily_avg,
            'peak': peak,
            'previous_period_total': previous_total,
            'delta_percent': delta_percent,
            'distinct_models': len(distinct_model_ids),
            'operations_count': len(breakdown),
        },
        'series': series,
        'breakdown': breakdown,
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


def serialize_velocity_monitor(monitor: ReportVelocityMonitor, include_data: bool = False):
    brand_obj = monitor.brand if monitor.brand_id else None
    brand_id_str = (brand_obj.client_id or str(brand_obj.id)) if brand_obj else ''
    brand_name = brand_obj.name if brand_obj else ''
    resolved_title = (monitor.title or '').strip() or format_velocity_monitor_title(
        monitor.department, monitor.unit, monitor.period, brand_name=brand_name
    )
    payload = {
        'id': monitor.id,
        'title': resolved_title,
        'raw_title': monitor.title or '',
        'department': monitor.department,
        'department_label': VELOCITY_MONITOR_DEPARTMENT_LABELS.get(monitor.department, monitor.department),
        'unit': monitor.unit,
        'unit_label': VELOCITY_MONITOR_UNIT_LABELS.get(monitor.unit, monitor.unit),
        'unit_phrase': VELOCITY_UNIT_PHRASES.get(monitor.unit, monitor.unit),
        'period': monitor.period,
        'period_label': VELOCITY_MONITOR_PERIOD_LABELS.get(monitor.period, monitor.period),
        'granularity': monitor.granularity,
        'granularity_label': VELOCITY_MONITOR_GRANULARITY_LABELS.get(monitor.granularity, monitor.granularity),
        'brand_id': brand_id_str,
        'brand_name': brand_name,
        'custom_date_from': monitor.custom_date_from.isoformat() if monitor.custom_date_from else '',
        'custom_date_to': monitor.custom_date_to.isoformat() if monitor.custom_date_to else '',
        'sort_order': int(monitor.sort_order or 0),
        'created_at': monitor.created_at.isoformat() if monitor.created_at else '',
        'updated_at': monitor.updated_at.isoformat() if monitor.updated_at else '',
    }
    if include_data:
        payload['analytics'] = get_velocity_monitor_report(
            department=monitor.department,
            unit=monitor.unit,
            period=monitor.period,
            granularity=monitor.granularity,
            date_from=monitor.custom_date_from.isoformat() if monitor.custom_date_from else None,
            date_to=monitor.custom_date_to.isoformat() if monitor.custom_date_to else None,
            brand_id=brand_id_str or None,
        )
    return payload


# ---------------------------------------------------------------------------
# تبويب المشاكل والعجز — العجز بين المراحل + الهالك
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# تفصيل الفقد على المراحل الأربع (القص / الطباعة / التطريز / الخياطة)
# ---------------------------------------------------------------------------

# المراحل التي يفصّلها تقرير العجز. المفاتيح ثابتة في الواجهة أيضاً.
STAGE_LOSS_LABELS = [
    ('cutting', 'القص والفرز قبل الطباعة'),
    ('printing', 'الطباعة'),
    ('embroidery', 'التطريز'),
    ('sewing', 'الخياطة (المكن)'),
]
STAGE_LOSS_LABEL_MAP = dict(STAGE_LOSS_LABELS)
STAGE_LOSS_KEYS = [key for key, _label in STAGE_LOSS_LABELS]

# حالات تعني أن الإرسالية استُلمت فعلياً (احتياط للسجلات القديمة بلا كمية مستلمة).
RECEIVED_DISPATCH_STATUSES = {'تم الاستلام', 'تم الاستلام بالمصنع'}


def _part_key(value):
    """مفتاح القطعة الموحّد من أي مسمّى عربي/إنجليزي مخزَّن."""
    text = str(value or '').strip()
    key = PART_KEY_ALIASES.get(text.lower()) or PART_KEY_ALIASES.get(text)
    return key or text or 'shirt'


def _chunked(values, size=400):
    for index in range(0, len(values), size):
        yield values[index:index + size]


def _part_stage_numbers(
    *,
    cut,
    before_print_good=0,
    before_print_defect=0,
    after_print_good=0,
    after_print_defect=0,
    after_sewing_good=0,
    after_sewing_defect=0,
    print_sent=0,
    print_received=0,
    embroidery_sent=0,
    embroidery_received=0,
    sewing_sent=0,
    sewing_received=0,
    print_open=False,
    embroidery_open=False,
    sewing_open=False,
):
    """يحسب مدخل/مخرج/فقد كل مرحلة لقطعة واحدة بالاعتماد على أرقامها وحدها.

    ملاحظة مهمة: ``counted_pieces`` (السليم) لا يشمل التالف، لذلك فقد القص
    والفرز قبل الطباعة = المقصوص − السليم المسجّل، وهو يتضمّن الهالك بطبيعته.
    لا نضيف ``before_print_defect`` مرة ثانية حتى لا يتضاعف الهالك.
    """
    cut = _to_int(cut)
    before_print_good = _to_int(before_print_good)
    before_print_defect = _to_int(before_print_defect)
    after_print_good = _to_int(after_print_good)
    after_print_defect = _to_int(after_print_defect)
    after_sewing_good = _to_int(after_sewing_good)
    after_sewing_defect = _to_int(after_sewing_defect)
    print_sent = _to_int(print_sent)
    print_received = _to_int(print_received)
    embroidery_sent = _to_int(embroidery_sent)
    embroidery_received = _to_int(embroidery_received)
    sewing_sent = _to_int(sewing_sent)
    sewing_received = _to_int(sewing_received)

    # 1) القص + الفرز قبل الطباعة: المخرج هو السليم المسجّل (أو المقصوص إن لم يُعدّ بعد).
    has_before_print_qc = before_print_good > 0 or before_print_defect > 0
    cut_out = before_print_good if has_before_print_qc else cut
    if cut:
        cut_out = min(cut, cut_out)
    cutting_loss = max(0, cut - cut_out)

    # 2) الطباعة و3) التطريز: مخرج كل مرحلة هو السليم المسجّل في العد بعد الطباعة
    #    (لأن التالف لا يُحتسب سليماً)، وإلا فالكمية المستلمة فعلياً من الورشة.
    has_after_print_qc = after_print_good > 0 or after_print_defect > 0
    print_entry = 0
    print_exit = 0
    embroidery_entry = 0
    embroidery_exit = 0

    if print_sent > 0 and embroidery_sent == 0:
        print_entry = print_sent
        if has_after_print_qc:
            print_exit = after_print_good
        elif print_open:
            # تشغيلات طباعة لم تُستلم بالكامل بعد: لا نعدّ القطع المتبقية بالمطبعة كفقد.
            print_exit = print_sent
        else:
            print_exit = print_received if print_received > 0 else print_sent
    elif embroidery_sent > 0 and print_sent == 0:
        embroidery_entry = embroidery_sent
        if has_after_print_qc:
            embroidery_exit = after_print_good
        elif embroidery_open:
            embroidery_exit = embroidery_sent
        else:
            embroidery_exit = embroidery_received if embroidery_received > 0 else embroidery_sent
    elif print_sent > 0 and embroidery_sent > 0:
        # قطعة مرّت على المسارين (طباعة + تطريز): نحسب فقد الاستلام لكل مسار دون تجاهل عيوب الفرز بعد الطباعة.
        print_entry = print_sent
        print_exit = print_sent if print_open else (print_received if print_received > 0 else print_sent)
        embroidery_entry = embroidery_sent
        if has_after_print_qc:
            embroidery_exit = min(embroidery_entry, after_print_good)
        elif embroidery_open:
            embroidery_exit = embroidery_sent
        else:
            embroidery_exit = embroidery_received if embroidery_received > 0 else embroidery_sent
    else:
        # لا توجد إرساليات مطابع/تطريز: نعتمد عد ما قبل/بعد الطباعة فقط.
        print_entry = cut_out
        print_exit = after_print_good if has_after_print_qc else print_entry
        if print_entry:
            print_exit = min(print_entry, print_exit)

    printing_loss = max(0, print_entry - print_exit)
    embroidery_loss = max(0, embroidery_entry - embroidery_exit)

    # 4) الخياطة (المكن): مخرجها هو السليم المسجّل بعد المكن، وإلا المستلم من الورشة.
    has_after_sewing_qc = after_sewing_good > 0 or after_sewing_defect > 0
    fallback_entry = max(print_exit, embroidery_exit, after_print_good or 0) or cut_out
    sewing_entry = sewing_sent if sewing_sent > 0 else fallback_entry
    if sewing_sent > 0 or sewing_received > 0:
        if has_after_sewing_qc:
            sewing_exit = after_sewing_good
        elif sewing_open:
            # إرساليات مكن لم تُستلم بالكامل بعد (استلام جزئي أو جارية): لا نحتسب المتبقي بالورشة عجزاً.
            sewing_exit = sewing_sent or sewing_entry
        else:
            sewing_exit = sewing_received if sewing_received > 0 else sewing_sent or sewing_entry
    else:
        sewing_exit = after_sewing_good if has_after_sewing_qc else sewing_entry
    if sewing_entry:
        sewing_exit = min(sewing_entry, sewing_exit)
    sewing_loss = max(0, sewing_entry - sewing_exit)

    # العدد السليم النهائي = أحدث مرحلة فرز فيها بيانات فعلية (سليم أو تالف).
    if after_sewing_good > 0 or after_sewing_defect > 0:
        final_good = after_sewing_good
    elif after_print_good > 0 or after_print_defect > 0:
        final_good = after_print_good
    elif before_print_good > 0 or before_print_defect > 0:
        final_good = before_print_good
    elif sewing_sent > 0 or sewing_received > 0:
        final_good = sewing_exit
    elif (
        print_sent > 0 or print_received > 0
        or embroidery_sent > 0 or embroidery_received > 0
    ):
        final_good = max(print_exit, embroidery_exit)
    else:
        final_good = cut

    loss_by_stage = {
        'cutting': cutting_loss,
        'printing': printing_loss,
        'embroidery': embroidery_loss,
        'sewing': sewing_loss,
    }

    stages = [
        {'key': 'cutting', 'label': STAGE_LOSS_LABEL_MAP['cutting'],
         'in_qty': cut, 'out_qty': cut_out, 'loss': cutting_loss},
        {'key': 'printing', 'label': STAGE_LOSS_LABEL_MAP['printing'],
         'in_qty': print_entry, 'out_qty': print_exit, 'loss': printing_loss},
        {'key': 'embroidery', 'label': STAGE_LOSS_LABEL_MAP['embroidery'],
         'in_qty': embroidery_entry, 'out_qty': embroidery_exit, 'loss': embroidery_loss},
        {'key': 'sewing', 'label': STAGE_LOSS_LABEL_MAP['sewing'],
         'in_qty': sewing_entry, 'out_qty': sewing_exit, 'loss': sewing_loss},
    ]

    return {
        'cut_pieces': cut,
        'good_pieces': final_good,
        'printed_pieces': max(print_sent, embroidery_sent) if (print_sent > 0 and embroidery_sent > 0) else (print_sent + embroidery_sent),
        'sewn_pieces': sewing_sent,
        'shortage': max(0, cut - final_good),
        'qc_before_print': before_print_good,
        'before_print_defect': before_print_defect,
        'qc_after_print': after_print_good,
        'after_print_defect': after_print_defect,
        'qc_after_sewing': after_sewing_good,
        'after_sewing_defect': after_sewing_defect,
        'print_sent': print_sent,
        'print_received': print_received,
        'print_loss': printing_loss,
        'embroidery_sent': embroidery_sent,
        'embroidery_received': embroidery_received,
        'embroidery_loss': embroidery_loss,
        'sewing_sent': sewing_sent,
        'sewing_received': sewing_received,
        'sewing_loss': sewing_loss,
        'stages': stages,
        'loss_by_stage': loss_by_stage,
    }


def _model_part_cut_pieces(model, part):
    """المقصوص الفعلي لقطعة واحدة من أعمدة الموديل (بدون خلط بين القطع)."""
    if part in ('shirt', 'pants', 'jacket'):
        value = int(getattr(model, f'cut_{part}_pieces', 0) or 0)
        if value:
            return value
    if part == 'single':
        total = int(model.total_cut_pieces or 0)
        if total:
            return total
    # الموديلات القديمة (بلا garment_parts) تحفظ الإجمالي فقط: ننسبه لأول قطعة
    # حتى لا يتكرر الإجمالي على كل قطعة ولا يظهر صفراً مضللاً.
    if not (getattr(model, 'garment_parts', None) or []):
        parts = _model_parts(model)
        if parts and parts[0] == part:
            return int(model.total_cut_pieces or 0)
    return 0


def _bulk_part_stage_numbers(model_ids):
    """أرقام كل قطعة/مرحلة لكل الموديلات باستعلامات مجمّعة (بدون N+1).

    يعيد ``{model_id: {part: numbers}}`` بنفس شكل ``_part_stage_numbers`` حتى
    تتطابق أرقام تبويب العجز مع تفصيل الموديل تماماً.
    """
    model_ids = [int(model_id) for model_id in model_ids if model_id is not None]
    result = {}
    if not model_ids:
        return result

    cut_map = defaultdict(int)
    qc_map = defaultdict(dict)
    print_map = defaultdict(lambda: [0, 0, 0, 0, False, False])
    sewing_map = defaultdict(lambda: [0, 0, False])

    for chunk in _chunked(model_ids):
        for row in (
            CuttingRecord.objects.filter(model_id__in=chunk, is_sub_cut=False)
            .values('model_id', 'part_type')
            .annotate(total=Sum('pieces_count'))
        ):
            cut_map[(row['model_id'], _part_key(row['part_type']))] += int(row['total'] or 0)

        for row in (
            QCRecord.objects.filter(model_id__in=chunk)
            .values('model_id', 'part_type', 'stage')
            .annotate(good=Sum('counted_pieces'), defect=Sum('defect_pieces'))
        ):
            key = (row['model_id'], _part_key(row['part_type']))
            qc_map[key][row['stage']] = (int(row['good'] or 0), int(row['defect'] or 0))

        for row in (
            PrintDispatch.objects.filter(model_id__in=chunk)
            .values('model_id', 'piece_type', 'print_type', 'print_location', 'status')
            .annotate(sent=Sum('pieces_count'), received=Sum('received_pieces'))
        ):
            key = (row['model_id'], _part_key(row['piece_type']))
            sent = int(row['sent'] or 0)
            received = int(row['received'] or 0)
            row_status = str(row['status'] or '')
            is_open = row_status not in RECEIVED_DISPATCH_STATUSES
            if not received and not is_open:
                received = sent
            is_embroidery = (
                'تطريز' in str(row['print_type'] or '')
                or 'تطريز' in str(row['print_location'] or '')
            )
            bucket = print_map[key]
            if is_embroidery:
                bucket[2] += sent
                bucket[3] += received
                if is_open:
                    bucket[5] = True
            else:
                bucket[0] += sent
                bucket[1] += received
                if is_open:
                    bucket[4] = True

        for row in (
            SewingDispatch.objects.filter(model_id__in=chunk)
            .values('model_id', 'piece_type', 'status')
            .annotate(sent=Sum('pieces_count'), received=Sum('received_pieces'))
        ):
            key = (row['model_id'], _part_key(row['piece_type']))
            sent = int(row['sent'] or 0)
            received = int(row['received'] or 0)
            row_status = str(row['status'] or '')
            is_open = row_status not in RECEIVED_DISPATCH_STATUSES
            if not received and not is_open:
                received = sent
            sewing_map[key][0] += sent
            sewing_map[key][1] += received
            if is_open:
                sewing_map[key][2] = True

    for model_id, part in set(cut_map) | set(qc_map) | set(print_map) | set(sewing_map):
        stages = qc_map.get((model_id, part), {})
        before_print_good, before_print_defect = stages.get('before_print', (0, 0))
        after_print_good, after_print_defect = stages.get('after_print', (0, 0))
        after_sewing_good, after_sewing_defect = stages.get('after_sewing', (0, 0))
        print_sent, print_received, embroidery_sent, embroidery_received, print_open, embroidery_open = print_map.get(
            (model_id, part), [0, 0, 0, 0, False, False]
        )
        sewing_sent, sewing_received, sewing_open = sewing_map.get((model_id, part), [0, 0, False])
        result.setdefault(model_id, {})[part] = _part_stage_numbers(
            cut=cut_map.get((model_id, part), 0),
            before_print_good=before_print_good,
            before_print_defect=before_print_defect,
            after_print_good=after_print_good,
            after_print_defect=after_print_defect,
            after_sewing_good=after_sewing_good,
            after_sewing_defect=after_sewing_defect,
            print_sent=print_sent,
            print_received=print_received,
            embroidery_sent=embroidery_sent,
            embroidery_received=embroidery_received,
            sewing_sent=sewing_sent,
            sewing_received=sewing_received,
            print_open=print_open,
            embroidery_open=embroidery_open,
            sewing_open=sewing_open,
        )
    return result


def _combine_part_numbers(items):
    """يدمج أرقام عدة قطع في رقم واحد (يُستخدم للموديلات أحادية القطعة القديمة)."""
    def _sum(key):
        return sum(int(item.get(key, 0) or 0) for item in items)

    return _part_stage_numbers(
        cut=_sum('cut_pieces'),
        before_print_good=_sum('qc_before_print'),
        before_print_defect=_sum('before_print_defect'),
        after_print_good=_sum('qc_after_print'),
        after_print_defect=_sum('after_print_defect'),
        after_sewing_good=_sum('qc_after_sewing'),
        after_sewing_defect=_sum('after_sewing_defect'),
        print_sent=_sum('print_sent'),
        print_received=_sum('print_received'),
        embroidery_sent=_sum('embroidery_sent'),
        embroidery_received=_sum('embroidery_received'),
        sewing_sent=_sum('sewing_sent'),
        sewing_received=_sum('sewing_received'),
    )


def get_quality_shortage_report(search=None, sort='shortage', date_from=None, date_to=None):
    """تبويب "المشاكل والعجز": المقصوص مقابل العدد الحالي السليم لكل موديل + الهالك."""
    start = _parse_iso_date(date_from)
    end = _parse_iso_date(date_to)

    # استبعاد الموديلات المحذوفة من تقرير العجز أيضاً.
    qs = ModelItem.objects.filter(is_deleted=False)
    if search:
        qs = qs.filter(model_code__icontains=search.strip())
    if start:
        qs = qs.filter(created_at__date__gte=start)
    if end:
        qs = qs.filter(created_at__date__lte=end)

    models = list(qs)
    numbers_by_model = _bulk_part_stage_numbers([model.id for model in models])
    rows = []
    total_cut = 0
    total_current = 0
    for model in models:
        cut = int(model.total_cut_pieces or 0)
        current = _current_good_pieces(model)
        shortage = max(0, cut - current)
        shortage_percent = round((shortage / cut) * 100, 1) if cut else 0.0
        total_cut += cut
        total_current += current
        stage = _coarse_stage(model.status)

        # فقد هذا الموديل موزّعاً على المراحل (مجموع القطع، وليس إجمالي الموديل).
        stage_losses = {key: 0 for key in STAGE_LOSS_KEYS}
        for numbers in numbers_by_model.get(model.id, {}).values():
            for key in STAGE_LOSS_KEYS:
                stage_losses[key] += numbers['loss_by_stage'][key]

        rows.append({
            'model_id': model.id,
            'client_id': model.client_id or '',
            'model_code': model.model_code,
            'model_type': model.model_type or '',
            'image': model.image or '',
            'status': model.status or '',
            'stage': stage,
            'stage_label': COARSE_STAGE_LABEL_MAP.get(stage, model.status or ''),
            'garment_composition': model.garment_composition or '',
            'composition_label': GARMENT_COMPOSITION_LABELS.get(model.garment_composition or 'two_pieces', ''),
            'cut_pieces': cut,
            'current_pieces': current,
            'shortage': shortage,
            'shortage_percent': shortage_percent,
            'stage_losses': stage_losses,
        })

    if sort == 'code':
        rows.sort(key=lambda item: item['model_code'])
    elif sort == 'cut':
        rows.sort(key=lambda item: item['cut_pieces'], reverse=True)
    elif sort == 'percent':
        rows.sort(key=lambda item: item['shortage_percent'], reverse=True)
    elif sort == 'loss':
        rows.sort(key=lambda item: sum(item['stage_losses'].values()), reverse=True)
    else:
        rows.sort(key=lambda item: item['shortage'], reverse=True)

    # إجمالي الفقد لكل مرحلة على مستوى كل الموديلات المعروضة.
    stage_loss_totals = []
    for key, label in STAGE_LOSS_LABELS:
        total_loss = sum(int(row['stage_losses'].get(key, 0) or 0) for row in rows)
        models_count = sum(1 for row in rows if int(row['stage_losses'].get(key, 0) or 0) > 0)
        stage_loss_totals.append({
            'key': key,
            'label': label,
            'loss': total_loss,
            'models_count': models_count,
        })
    stage_loss_totals.sort(key=lambda item: item['loss'], reverse=True)
    loss_by_stage = {item['key']: item['loss'] for item in stage_loss_totals}

    stage_defect_labels = dict(QCRecord.STAGE_TYPES)
    filtered_model_ids = [m.id for m in models]
    defect_rows = (
        QCRecord.objects.filter(model_id__in=filtered_model_ids).values('stage')
        .annotate(defects=Sum('defect_pieces'), counted=Sum('counted_pieces'))
        .order_by('-defects')
    ) if filtered_model_ids else []
    defects_by_stage = [
        {
            'stage': row['stage'],
            'label': stage_defect_labels.get(row['stage'], row['stage']),
            'defects': int(row['defects'] or 0),
            'counted': int(row['counted'] or 0),
        }
        for row in defect_rows
    ]
    worst_stage = (
        defects_by_stage[0]
        if defects_by_stage
        else {'stage': '', 'label': '—', 'defects': 0, 'counted': 0}
    )
    total_defects = sum(item['defects'] for item in defects_by_stage)

    total_shortage = sum(int(row['shortage'] or 0) for row in rows)
    total_shortage_percent = round((total_shortage / total_cut) * 100, 1) if total_cut else 0.0

    return {
        'summary': {
            'models_count': len(rows),
            'total_cut_pieces': total_cut,
            'total_current_pieces': total_current,
            'total_shortage': total_shortage,
            'total_shortage_percent': total_shortage_percent,
            'total_defects': total_defects,
            'worst_stage': worst_stage,
            'loss_by_stage': loss_by_stage,
        },
        'defects_by_stage': defects_by_stage,
        'stage_loss_totals': stage_loss_totals,
        'models': rows,
        'sort': sort,
        'search': search or '',
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


def _model_stage_waterfall(model):
    """تفصيل مراحل الموديل (مدخل/مخرج/فقد) لكل قطعة على حدة.

    يعتمد على نفس دالة الحساب المستخدمة في تبويب العجز حتى تتطابق الأرقام تماماً،
    ويفصل الفقد على أربع مراحل: القص والفرز قبل الطباعة، الطباعة، التطريز، الخياطة.
    """
    parts = _model_parts(model)
    target = int(model.target_cut_quantity or 0)
    numbers_by_part = _bulk_part_stage_numbers([model.id]).get(model.id, {})
    # الموديلات أحادية القطعة القديمة قد تخزّن سجلاتها تحت مفاتيح أخرى (مثل shirt):
    # نجمعها في قطعة واحدة حتى لا يظهر التفصيل أصفاراً.
    if 'single' in parts and 'single' not in numbers_by_part and numbers_by_part:
        numbers_by_part['single'] = _combine_part_numbers(list(numbers_by_part.values()))

    part_rows = []
    cut_total = 0
    good_total = 0
    sewn_total = 0
    loss_totals = {key: 0 for key in STAGE_LOSS_KEYS}

    for part in parts:
        numbers = numbers_by_part.get(part)
        if numbers is None:
            # لا توجد أي سجلات لهذه القطعة: نعرض مقصوصها فقط بصفر فقد.
            numbers = _part_stage_numbers(cut=_model_part_cut_pieces(model, part))

        part_rows.append({
            'part': part,
            'label': PART_LABELS.get(part, part),
            **numbers,
        })
        cut_total += numbers['cut_pieces']
        good_total += numbers['good_pieces']
        sewn_total += numbers['sewn_pieces']
        for key in STAGE_LOSS_KEYS:
            loss_totals[key] += numbers['loss_by_stage'][key]

    assembly_in = (
        int(model.count_after_sewing or 0)
        or sewn_total
        or good_total
        or int(model.total_cut_pieces or 0)
    )
    sets_count = _current_good_pieces(model) or int(model.total_cut_pieces or 0) or int(model.target_cut_quantity or 0)

    finishing_records = list(FinishingRecord.objects.filter(model=model))
    ironing_records = list(AssemblyStageRecord.objects.filter(model=model, stage='ironing'))
    packaging_only_records = list(AssemblyStageRecord.objects.filter(model=model, stage='packaging'))
    dest_records = list(AssemblyStageRecord.objects.filter(model=model, stage='dest'))

    def _model_stage(key, label, records, in_qty=None, out_qty=None, loss=0):
        completed = [r for r in records if getattr(r, 'actual_exit_date', None)]
        if completed:
            status_key, status_label = 'completed', 'تم'
        elif records:
            status_key, status_label = 'in_progress', 'قيد التنفيذ'
        else:
            status_key, status_label = 'not_started', 'لم يبدأ'
        resolved_in = assembly_in if in_qty is None else int(in_qty or 0)
        resolved_out = (resolved_in if completed else 0) if out_qty is None else int(out_qty or 0)
        return {
            'key': key,
            'label': label,
            'in_qty': resolved_in,
            'out_qty': resolved_out,
            'loss': int(loss or 0),
            'status': status_key,
            'status_label': status_label,
            'records_count': len(records),
            'completed_count': len(completed),
        }

    dest_rec = dest_records[0] if dest_records else None
    dest_in = int(dest_rec.expected_pieces or 0) if (dest_rec and dest_rec.expected_pieces) else sets_count
    dest_out = (
        int(dest_rec.completed_pieces)
        if (dest_rec and dest_rec.completed_pieces is not None)
        else (dest_in if (dest_rec and dest_rec.actual_exit_date) else 0)
    )
    dest_loss = int(dest_rec.shortage_pieces or 0) if dest_rec else 0

    model_stages = [
        _model_stage('finishing', 'التشطيب', finishing_records),
        _model_stage('ironing', 'المكواة', ironing_records),
        _model_stage('packaging', 'التعبئة والتغليف', packaging_only_records, in_qty=sets_count),
        _model_stage('dest', 'الدَست', dest_records, in_qty=dest_in, out_qty=dest_out, loss=dest_loss),
    ]

    return {
        'model': {
            'id': model.id,
            'model_code': model.model_code,
            'model_type': model.model_type or '',
            'image': model.image or '',
            'status': model.status or '',
            'stage': _coarse_stage(model.status),
            'stage_label': COARSE_STAGE_LABEL_MAP.get(_coarse_stage(model.status), model.status or ''),
            'garment_composition': model.garment_composition or '',
            'composition_label': GARMENT_COMPOSITION_LABELS.get(model.garment_composition or 'two_pieces', ''),
            'target_cut_quantity': target,
            'total_cut_pieces': int(model.total_cut_pieces or 0),
            'count_after_sewing': int(model.count_after_sewing or 0),
            'dest_expected_pieces': dest_in if dest_rec else 0,
            'dest_completed_pieces': dest_rec.completed_pieces if dest_rec else None,
            'dest_shortage_pieces': dest_loss,
        },
        'parts': part_rows,
        'model_stages': model_stages,
        'summary': {
            'cut_total': cut_total,
            'good_total': good_total,
            'shortage_total': max(0, cut_total - good_total),
            'shortage_percent': (
                round((max(0, cut_total - good_total) / cut_total) * 100, 1) if cut_total else 0.0
            ),
            'loss_by_stage': loss_totals,
            'dest_shortage': dest_loss,
        },
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


def get_model_stage_waterfall(model_id):
    model = ModelItem.objects.filter(id=model_id, is_deleted=False).first()
    if not model:
        return None
    return _model_stage_waterfall(model)


# ===========================================================================
# تقرير تقييم الورش (Workshop Evaluations Aggregated Report)
# ===========================================================================

def get_workshop_evaluations_report(category='all', search=None, date_from=None, date_to=None, sort='rating'):
    """
    تقرير مجمّع لتقييمات الورش والمطابع عبر الأقسام الثلاثة (مطابع / مكن / تشطيب):
    يعيد لكل ورشة متوسط كل معيار، المتوسط العام، إجمالي التشغيلات، نسبة الالتزام بالمواعيد %،
    ونسبة العيوب/الهوالك % من سجلات الفرز المرتبطة بموديلاتها (مع دعم الدورات المتعددة لخط السير الديناميكي).
    """
    start = _parse_iso_date(date_from)
    end = _parse_iso_date(date_to)
    clean_category = (category or 'all').strip().lower()
    if clean_category not in ('all', 'printing', 'sewing', 'finishing'):
        clean_category = 'all'
    clean_search = _normalize_arabic(search)
    clean_sort = (sort or 'rating').strip().lower()

    # فهرسة الورش المسجلة بالمعرف وبالاسم للربط السريع.
    workshops_by_id = {}
    workshops_by_name = {}
    for w in Workshop.objects.all():
        workshops_by_id[w.pk] = w
        if w.name:
            workshops_by_name[w.name.strip().lower()] = w

    def _entry_key(stage_key, workshop_obj, raw_name):
        name = (workshop_obj.name if workshop_obj else (raw_name or '')).strip()
        if not name:
            return None, ''
        return (stage_key, name.lower()), name

    rows_map = {}

    def _get_row(stage_key, workshop_obj, raw_name):
        if workshop_obj is None and raw_name:
            workshop_obj = workshops_by_name.get(raw_name.strip().lower())
        key, display_name = _entry_key(stage_key, workshop_obj, raw_name)
        if key is None:
            return None
        if key not in rows_map:
            stage_defs = get_workshop_criteria_defs(stage_key)
            rows_map[key] = {
                'workshop_id': (workshop_obj.client_id or str(workshop_obj.pk)) if workshop_obj else '',
                'workshop_name': display_name,
                'phone': (workshop_obj.phone or '') if workshop_obj else '',
                'category': stage_key,
                'category_label': WORKSHOP_EVALUATION_STAGE_LABELS.get(stage_key, stage_key),
                'delivery_scores': [],
                'work_scores': [],
                'finishing_scores': [],
                'overall_scores': [],
                'auto_timeliness_scores': [],
                'criteria_scores_map': {ckey: [] for ckey, _clabel in stage_defs},
                'total_dispatches': 0,
                'completed_dispatches': 0,
                'timed_dispatches': 0,
                'on_time_count': 0,
                'delayed_count': 0,
                'dispatched_pieces': 0,
                'dispatch_shortage_pieces': 0,
                'model_part_pairs': set(),
                'routing_print_keys': set(),   # (model_id, routing_piece_id, cycle_number)
                'routing_sewing_groups': set(),  # (model_id, routing_group_id)
                'routing_sewing_pieces': set(),  # (model_id, routing_piece_id)
                'sewing_dispatch_pieces': {},
                'matched_finishing_ids': set(),
                'finishing_delivered_pieces': 0,
                'finishing_repairs_pieces': 0,
                'finishing_scrap_pieces': 0,
                'finishing_shortages_pieces': 0,
                'recent_evaluations': [],
            }
        return rows_map[key]

    # 1) تجميع الإرساليات (المطابع / المكن / التشطيب) لحساب إجمالي التشغيلات ونسبة الالتزام/التأخير والعجز.
    if clean_category in ('all', 'printing'):
        p_qs = PrintDispatch.objects.filter(model__is_deleted=False).select_related('workshop', 'model')
        if start:
            p_qs = p_qs.filter(dispatch_date__gte=start)
        if end:
            p_qs = p_qs.filter(dispatch_date__lte=end)
        for disp in p_qs:
            row = _get_row('printing', disp.workshop, disp.print_house)
            if not row:
                continue
            row['total_dispatches'] += 1
            sent_pcs = int(disp.pieces_count or 0)
            row['dispatched_pieces'] += sent_pcs
            if disp.routing_piece_id:
                row['routing_print_keys'].add((disp.model_id, disp.routing_piece_id, int(disp.cycle_number or 1)))
            else:
                row['model_part_pairs'].add((disp.model_id, _part_key(disp.piece_type)))
            is_done = disp.status in RECEIVED_DISPATCH_STATUSES
            if is_done:
                row['completed_dispatches'] += 1
                rec_pcs = int(disp.received_pieces or 0)
                if sent_pcs > 0 and 0 < rec_pcs < sent_pcs:
                    row['dispatch_shortage_pieces'] += (sent_pcs - rec_pcs)
                if disp.expected_delivery_date and disp.received_date:
                    row['timed_dispatches'] += 1
                    t_score = compute_timeliness_score(disp.expected_delivery_date, disp.received_date)
                    if t_score is not None:
                        row['auto_timeliness_scores'].append(t_score)
                    if disp.received_date <= disp.expected_delivery_date:
                        row['on_time_count'] += 1
                    else:
                        row['delayed_count'] += 1

    if clean_category in ('all', 'sewing'):
        s_qs = SewingDispatch.objects.filter(model__is_deleted=False).select_related('workshop', 'model')
        if start:
            s_qs = s_qs.filter(dispatched_date__gte=start)
        if end:
            s_qs = s_qs.filter(dispatched_date__lte=end)
        for disp in s_qs:
            row = _get_row('sewing', disp.workshop, disp.workshop_name)
            if not row:
                continue
            row['total_dispatches'] += 1
            sent_pcs = int(disp.pieces_count or 0)
            rec_pcs_est = int(disp.received_pieces or 0) or sent_pcs
            row['dispatched_pieces'] += sent_pcs
            if disp.routing_group_id:
                row['routing_sewing_groups'].add((disp.model_id, disp.routing_group_id))
                gk = ('group', disp.model_id, disp.routing_group_id)
                row['sewing_dispatch_pieces'][gk] = row['sewing_dispatch_pieces'].get(gk, 0) + rec_pcs_est
            elif disp.routing_piece_id:
                row['routing_sewing_pieces'].add((disp.model_id, disp.routing_piece_id))
                pk_key = ('piece', disp.model_id, disp.routing_piece_id)
                row['sewing_dispatch_pieces'][pk_key] = row['sewing_dispatch_pieces'].get(pk_key, 0) + rec_pcs_est
            else:
                part_k = _part_key(disp.piece_type)
                row['model_part_pairs'].add((disp.model_id, part_k))
                lk = ('part', disp.model_id, part_k)
                row['sewing_dispatch_pieces'][lk] = row['sewing_dispatch_pieces'].get(lk, 0) + rec_pcs_est
            is_done = disp.status in RECEIVED_DISPATCH_STATUSES
            if is_done:
                row['completed_dispatches'] += 1
                rec_pcs = int(disp.received_pieces or 0)
                if sent_pcs > 0 and 0 < rec_pcs < sent_pcs:
                    row['dispatch_shortage_pieces'] += (sent_pcs - rec_pcs)
                if disp.expected_delivery_date and disp.received_date:
                    row['timed_dispatches'] += 1
                    t_score = compute_timeliness_score(disp.expected_delivery_date, disp.received_date)
                    if t_score is not None:
                        row['auto_timeliness_scores'].append(t_score)
                    if disp.received_date <= disp.expected_delivery_date:
                        row['on_time_count'] += 1
                    else:
                        row['delayed_count'] += 1

    if clean_category in ('all', 'finishing'):
        f_qs = FinishingRecord.objects.filter(model__is_deleted=False).select_related('workshop', 'model')
        if start:
            f_qs = f_qs.filter(entry_date__gte=start)
        if end:
            f_qs = f_qs.filter(entry_date__lte=end)
        for rec in f_qs:
            if not (rec.vendor_name or '').strip() and not rec.workshop_id:
                continue
            row = _get_row('finishing', rec.workshop, rec.vendor_name)
            if not row:
                continue
            row['total_dispatches'] += 1
            row['model_part_pairs'].add((rec.model_id, _part_key(rec.part_type)))
            if rec.actual_exit_date:
                row['completed_dispatches'] += 1
                if rec.expected_exit_date:
                    row['timed_dispatches'] += 1
                    t_score = compute_timeliness_score(rec.expected_exit_date, rec.actual_exit_date)
                    if t_score is not None:
                        row['auto_timeliness_scores'].append(t_score)
                    if rec.actual_exit_date <= rec.expected_exit_date:
                        row['on_time_count'] += 1
                    else:
                        row['delayed_count'] += 1

    # 2) تجميع التقييمات المسجلة (WorkshopEvaluation) بمعايير كل نوع جهة.
    eval_qs = WorkshopEvaluation.objects.filter(model__is_deleted=False).select_related('workshop', 'model')
    if clean_category != 'all':
        eval_qs = eval_qs.filter(stage=clean_category)
    if start:
        eval_qs = eval_qs.filter(created_at__date__gte=start)
    if end:
        eval_qs = eval_qs.filter(created_at__date__lte=end)

    total_evaluations = 0
    for ev in eval_qs.order_by('-created_at', '-id'):
        row = _get_row(ev.stage, ev.workshop, ev.workshop_name)
        if not row:
            continue
        total_evaluations += 1
        resolved_criteria = ev.get_resolved_criteria_scores()
        row['delivery_scores'].append(int(resolved_criteria.get('delivery_timeliness', ev.delivery_timeliness or 0)))
        row['work_scores'].append(int(ev.work_quality or 0))
        row['finishing_scores'].append(int(ev.finishing_quality or 0))
        row['overall_scores'].append(float(ev.overall_score or 0.0))
        for ckey, cval in resolved_criteria.items():
            row['criteria_scores_map'].setdefault(ckey, []).append(int(cval or 0))
        if len(row['recent_evaluations']) < 8:
            row['recent_evaluations'].append({
                'id': ev.client_id or str(ev.id),
                'model_code': ev.model.model_code if ev.model_id else '',
                'stage': ev.stage,
                'delivery_timeliness': int(ev.delivery_timeliness or 0),
                'work_quality': int(ev.work_quality or 0),
                'finishing_quality': int(ev.finishing_quality or 0),
                'criteria_scores': resolved_criteria,
                'overall_score': ev.overall_score,
                'notes': ev.notes or '',
                'evaluated_by': ev.evaluated_by or '',
                'created_at': ev.created_at.strftime('%Y-%m-%d %H:%M') if ev.created_at else '',
            })

    # 3) حساب نسب العيوب والهوالك من سجلات الجودة (QCRecord) مع دعم الدورات المتعددة في خط السير الديناميكي.
    all_model_ids = sorted(
        {mid for row in rows_map.values() for (mid, _p) in row['model_part_pairs']}
        | {mid for row in rows_map.values() for (mid, _rp, _cy) in row['routing_print_keys']}
        | {mid for row in rows_map.values() for (mid, _rg) in row['routing_sewing_groups']}
        | {mid for row in rows_map.values() for (mid, _rp) in row['routing_sewing_pieces']}
    )
    qc_legacy_totals = defaultdict(lambda: [0, 0])         # (model_id, part_key, stage) -> [good, defect]
    qc_routing_cycle_totals = defaultdict(lambda: [0, 0])  # (model_id, routing_piece_id, cycle_number, stage) -> [good, defect]
    qc_routing_piece_totals = defaultdict(lambda: [0, 0])  # (model_id, routing_piece_id, stage) -> [good, defect]
    group_to_piece_ids = defaultdict(set)

    all_group_ids = sorted({rg for row in rows_map.values() for (_mid, rg) in row['routing_sewing_groups']})
    if all_group_ids:
        for pc in ModelRoutingPiece.objects.filter(group_id__in=all_group_ids).values('id', 'group_id'):
            group_to_piece_ids[pc['group_id']].add(pc['id'])

    for chunk in _chunked(all_model_ids):
        for qrow in (
            QCRecord.objects.filter(model_id__in=chunk, stage__in=('after_print', 'after_sewing'))
            .values('model_id', 'part_type', 'stage', 'routing_piece_id', 'cycle_number')
            .annotate(good=Sum('counted_pieces'), defect=Sum('defect_pieces'))
        ):
            g = int(qrow['good'] or 0)
            d = int(qrow['defect'] or 0)
            rp_id = qrow['routing_piece_id']
            if rp_id:
                ck = (qrow['model_id'], rp_id, int(qrow['cycle_number'] or 1), qrow['stage'])
                qc_routing_cycle_totals[ck][0] += g
                qc_routing_cycle_totals[ck][1] += d
                pk = (qrow['model_id'], rp_id, qrow['stage'])
                qc_routing_piece_totals[pk][0] += g
                qc_routing_piece_totals[pk][1] += d
            else:
                lk = (qrow['model_id'], _part_key(qrow['part_type']), qrow['stage'])
                qc_legacy_totals[lk][0] += g
                qc_legacy_totals[lk][1] += d

    # 3b) ربط سجلات التشطيب (FinishingRecord) بورش المكن (sewing) لحساب نسب ونجوم التصاليح والهالك تلقائياً.
    sewing_rows = [r for r in rows_map.values() if r['category'] == 'sewing']
    if sewing_rows:
        sewing_model_ids = sorted(
            {mid for r in sewing_rows for (mid, _p) in r['model_part_pairs']}
            | {mid for r in sewing_rows for (mid, _rg) in r['routing_sewing_groups']}
            | {mid for r in sewing_rows for (mid, _rp) in r['routing_sewing_pieces']}
        )
        finishing_by_model = defaultdict(list)
        for chunk in _chunked(sewing_model_ids):
            for frec in FinishingRecord.objects.filter(
                model_id__in=chunk, model__is_deleted=False
            ).select_related('model'):
                finishing_by_model[frec.model_id].append(frec)

        for row in sewing_rows:
            group_piece_pairs = set()
            for (mid, rg_id) in row['routing_sewing_groups']:
                for rp_id in group_to_piece_ids.get(rg_id, set()):
                    group_piece_pairs.add((mid, rp_id))
            target_models = (
                {mid for (mid, _p) in row['model_part_pairs']}
                | {mid for (mid, _rg) in row['routing_sewing_groups']}
                | {mid for (mid, _rp) in row['routing_sewing_pieces']}
            )
            for mid in target_models:
                for frec in finishing_by_model.get(mid, []):
                    if frec.pk in row['matched_finishing_ids']:
                        continue
                    matched_fallback_pcs = 0
                    is_match = False
                    if frec.routing_group_id and (mid, frec.routing_group_id) in row['routing_sewing_groups']:
                        is_match = True
                        matched_fallback_pcs = row['sewing_dispatch_pieces'].get(('group', mid, frec.routing_group_id), 0)
                    elif frec.routing_piece_id and (mid, frec.routing_piece_id) in row['routing_sewing_pieces']:
                        is_match = True
                        matched_fallback_pcs = row['sewing_dispatch_pieces'].get(('piece', mid, frec.routing_piece_id), 0)
                    elif frec.routing_piece_id and (mid, frec.routing_piece_id) in group_piece_pairs:
                        is_match = True
                        for (gmid, rg_id) in row['routing_sewing_groups']:
                            if gmid == mid and frec.routing_piece_id in group_to_piece_ids.get(rg_id, set()):
                                matched_fallback_pcs = row['sewing_dispatch_pieces'].get(('group', mid, rg_id), 0)
                                break
                    elif (mid, _part_key(frec.part_type)) in row['model_part_pairs']:
                        is_match = True
                        matched_fallback_pcs = row['sewing_dispatch_pieces'].get(('part', mid, _part_key(frec.part_type)), 0)

                    if not is_match:
                        continue
                    has_fin_data = (
                        bool(frec.actual_exit_date)
                        or int(frec.total_repairs or 0) > 0
                        or int(frec.total_scrap or 0) > 0
                        or int(frec.total_shortages or 0) > 0
                        or bool(frec.defects_matrix)
                    )
                    if not has_fin_data:
                        continue
                    delivered = int(frec.pieces_count or 0) or int(matched_fallback_pcs or 0)
                    if delivered <= 0:
                        delivered = int(getattr(frec.model, 'total_cut_pieces', 0) or 0)
                    if delivered <= 0:
                        continue
                    row['matched_finishing_ids'].add(frec.pk)
                    row['finishing_delivered_pieces'] += delivered
                    row['finishing_repairs_pieces'] += int(frec.total_repairs or 0)
                    row['finishing_scrap_pieces'] += int(frec.total_scrap or 0)
                    row['finishing_shortages_pieces'] += int(frec.total_shortages or 0)

    items = []
    for row in rows_map.values():
        if clean_search and clean_search not in _normalize_arabic(row['workshop_name']):
            continue
        eval_count = len(row['delivery_scores'])
        avg_delivery = round(sum(row['delivery_scores']) / eval_count, 2) if eval_count else 0.0
        avg_work = round(sum(row['work_scores']) / eval_count, 2) if eval_count else 0.0
        avg_finishing = round(sum(row['finishing_scores']) / eval_count, 2) if eval_count else 0.0
        overall_avg = (
            round(sum(row['overall_scores']) / eval_count, 2)
            if eval_count else 0.0
        )

        criteria_averages = {}
        for ckey, _clabel in get_workshop_criteria_defs(row['category']):
            vals = row['criteria_scores_map'].get(ckey) or []
            criteria_averages[ckey] = round(sum(vals) / len(vals), 2) if vals else 0.0

        auto_timeliness_scores = row['auto_timeliness_scores']
        auto_timeliness_score = (
            round(sum(auto_timeliness_scores) / len(auto_timeliness_scores), 2)
            if auto_timeliness_scores else None
        )

        fin_delivered = int(row['finishing_delivered_pieces'] or 0)
        fin_repairs = int(row['finishing_repairs_pieces'] or 0)
        fin_scrap = int(row['finishing_scrap_pieces'] or 0)
        fin_shortages = int(row['finishing_shortages_pieces'] or 0)

        repairs_rate_pct = None
        repairs_score = None
        scrap_rate_pct = None
        scrap_score = None
        is_auto_rated = False

        if row['category'] == 'sewing':
            if fin_delivered > 0:
                repairs_rate_pct = round((fin_repairs / fin_delivered) * 100.0, 2)
                scrap_rate_pct = round((fin_scrap / fin_delivered) * 100.0, 2)
                repairs_score = compute_repairs_score(repairs_rate_pct)
                scrap_score = compute_scrap_score(scrap_rate_pct)

            effective_timeliness = (
                auto_timeliness_score
                if auto_timeliness_score is not None
                else (avg_delivery if eval_count > 0 else None)
            )
            if effective_timeliness is not None:
                criteria_averages['delivery_timeliness'] = effective_timeliness
                avg_delivery = effective_timeliness
            if repairs_score is not None:
                criteria_averages['repairs_score'] = repairs_score
            if scrap_score is not None:
                criteria_averages['scrap_score'] = scrap_score

            weighted_overall = compute_sewing_weighted_score(
                scrap_score=scrap_score,
                repairs_score=repairs_score,
                timeliness_score=effective_timeliness,
            )
            if weighted_overall is not None:
                overall_avg = weighted_overall
                is_auto_rated = True
        elif row['category'] == 'finishing':
            effective_timeliness = (
                auto_timeliness_score
                if auto_timeliness_score is not None
                else (avg_delivery if eval_count > 0 else None)
            )
            fin_q_vals = row['criteria_scores_map'].get('finishing_quality') or []
            avg_fin_q = round(sum(fin_q_vals) / len(fin_q_vals), 2) if fin_q_vals else None
            if effective_timeliness is not None:
                criteria_averages['delivery_timeliness'] = effective_timeliness
                avg_delivery = effective_timeliness
            fin_components = [v for v in (avg_fin_q, effective_timeliness) if v is not None]
            if fin_components:
                overall_avg = round(sum(fin_components) / len(fin_components), 2)
                if auto_timeliness_score is not None:
                    is_auto_rated = True

        timed = row['timed_dispatches']
        on_time_pct = round((row['on_time_count'] / timed) * 100.0, 1) if timed > 0 else None
        delay_pct = round((row['delayed_count'] / timed) * 100.0, 1) if timed > 0 else None

        qc_stage = (
            'after_print' if row['category'] == 'printing'
            else ('after_sewing' if row['category'] == 'sewing' else None)
        )
        good_sum = 0
        defect_sum = 0
        if qc_stage:
            for (mid, part) in row['model_part_pairs']:
                g, d = qc_legacy_totals.get((mid, part, qc_stage), (0, 0))
                good_sum += g
                defect_sum += d
            if row['category'] == 'printing':
                for (mid, rp_id, cyc) in row['routing_print_keys']:
                    g, d = qc_routing_cycle_totals.get((mid, rp_id, cyc, 'after_print'), (0, 0))
                    good_sum += g
                    defect_sum += d
            elif row['category'] == 'sewing':
                seen_sew_pieces = set()
                for (mid, rg_id) in row['routing_sewing_groups']:
                    for rp_id in group_to_piece_ids.get(rg_id, set()):
                        seen_sew_pieces.add((mid, rp_id))
                for (mid, rp_id) in row['routing_sewing_pieces']:
                    seen_sew_pieces.add((mid, rp_id))
                for (mid, rp_id) in seen_sew_pieces:
                    g, d = qc_routing_piece_totals.get((mid, rp_id, 'after_sewing'), (0, 0))
                    good_sum += g
                    defect_sum += d

        checked_total = good_sum + defect_sum
        shortage_pieces = int(row['dispatch_shortage_pieces'] or 0)
        defect_pct = round((defect_sum / checked_total) * 100.0, 1) if checked_total > 0 else 0.0
        loss_denom = max(checked_total, int(row['dispatched_pieces'] or 0))
        shortage_defect_total = defect_sum + shortage_pieces
        shortage_defect_pct = (
            round((shortage_defect_total / loss_denom) * 100.0, 1)
            if loss_denom > 0 else 0.0
        )

        items.append({
            'workshop_id': row['workshop_id'],
            'workshop_name': row['workshop_name'],
            'phone': row['phone'],
            'category': row['category'],
            'category_label': row['category_label'],
            'evaluations_count': eval_count,
            'avg_delivery': avg_delivery,
            'avg_work_quality': avg_work,
            'avg_finishing_quality': avg_finishing,
            'criteria_averages': criteria_averages,
            'overall_avg': overall_avg,
            'total_dispatches': row['total_dispatches'],
            'completed_dispatches': row['completed_dispatches'],
            'dispatched_pieces': int(row['dispatched_pieces'] or 0),
            'on_time_count': row['on_time_count'],
            'delayed_count': row['delayed_count'],
            'timed_dispatches': timed,
            'on_time_percent': on_time_pct,
            'delay_percent': delay_pct,
            'shortage_pieces': shortage_pieces,
            'defect_pieces': defect_sum,
            'total_checked_pieces': checked_total,
            'defect_percent': defect_pct,
            'shortage_defect_percent': shortage_defect_pct,
            'auto_timeliness_score': auto_timeliness_score,
            'repairs_pieces': fin_repairs,
            'scrap_pieces': fin_scrap,
            'finishing_shortages_pieces': fin_shortages,
            'finishing_delivered_pieces': fin_delivered,
            'repairs_rate_pct': repairs_rate_pct,
            'repairs_score': repairs_score,
            'scrap_rate_pct': scrap_rate_pct,
            'scrap_score': scrap_score,
            'is_auto_rated': is_auto_rated,
            'recent_evaluations': row['recent_evaluations'],
        })

    # الترتيب حسب الطلب (مع إبقاء الأعلى تقييماً افتراضياً للتوافقية).
    if clean_sort == 'least_delay':
        items.sort(key=lambda x: (
            1 if x['delay_percent'] is None else 0,
            x['delay_percent'] if x['delay_percent'] is not None else 999.0,
            -x['overall_avg'],
            x['workshop_name'],
        ))
    elif clean_sort == 'least_shortage':
        items.sort(key=lambda x: (
            x['shortage_defect_percent'],
            x['shortage_pieces'] + x['defect_pieces'],
            -x['overall_avg'],
            x['workshop_name'],
        ))
    elif clean_sort == 'most_dispatches':
        items.sort(key=lambda x: (-x['total_dispatches'], -x['overall_avg'], x['workshop_name']))
    else:
        items.sort(key=lambda x: (-x['overall_avg'], -x['evaluations_count'], -x['total_dispatches'], x['workshop_name']))

    rated_items = sorted(
        [item for item in items if item['evaluations_count'] > 0 or item['is_auto_rated']],
        key=lambda x: (-x['overall_avg'], -x['evaluations_count'], -x['total_dispatches'], x['workshop_name']),
    )
    avg_overall = (
        round(sum(item['overall_avg'] for item in rated_items) / len(rated_items), 2)
        if rated_items else 0.0
    )
    timed_items = [item for item in items if item['on_time_percent'] is not None]
    avg_on_time = (
        round(sum(item['on_time_percent'] for item in timed_items) / len(timed_items), 1)
        if timed_items else 0.0
    )
    avg_delay = round(100.0 - avg_on_time, 1) if timed_items else 0.0

    delayed_items = sorted(
        [item for item in items if (item['delay_percent'] or 0) > 0],
        key=lambda x: (-(x['delay_percent'] or 0.0), -(x['delayed_count'] or 0), x['workshop_name']),
    )
    worst_delayed = delayed_items[0] if delayed_items else None

    criteria_definitions = {
        stage_key: [{'key': k, 'label': lbl} for k, lbl in defs]
        for stage_key, defs in WORKSHOP_EVALUATION_CRITERIA.items()
    }

    return {
        'category': clean_category,
        'search': search or '',
        'sort': clean_sort,
        'date_from': start.isoformat() if start else '',
        'date_to': end.isoformat() if end else '',
        'criteria_definitions': criteria_definitions,
        'summary': {
            'total_workshops': len(items),
            'rated_workshops': len(rated_items),
            'total_evaluations': total_evaluations,
            'avg_overall': avg_overall,
            'avg_on_time_percent': avg_on_time,
            'avg_delay_percent': avg_delay,
            'top_workshop': rated_items[0]['workshop_name'] if rated_items else '—',
            'top_workshop_score': rated_items[0]['overall_avg'] if rated_items else 0.0,
            'top_workshop_category_label': rated_items[0]['category_label'] if rated_items else '',
            'worst_delayed_workshop': worst_delayed['workshop_name'] if worst_delayed else '',
            'worst_delayed_percent': worst_delayed['delay_percent'] if worst_delayed else 0.0,
            'worst_delayed_count': worst_delayed['delayed_count'] if worst_delayed else 0,
            'worst_delayed_category_label': worst_delayed['category_label'] if worst_delayed else '',
        },
        'workshops': items,
        'generated_at': datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


# ---------------------------------------------------------------------------
# تقرير التكلفة والربحية لكل موديل (صلاحية عليا: view_model_costing_profitability)
# ---------------------------------------------------------------------------
_DEC_ZERO = Decimal('0')
_DEC_TWO = Decimal('0.01')
_DEC_HUNDRED = Decimal('100')
LOW_MARGIN_THRESHOLD_PCT = Decimal('15.00')


def _to_dec(value) -> Decimal:
    if value is None or value == '':
        return _DEC_ZERO
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return _DEC_ZERO


def _q2(value: Decimal) -> Decimal:
    return _to_dec(value).quantize(_DEC_TWO, rounding=ROUND_HALF_UP)


def _pct(part: Decimal, whole: Decimal) -> float:
    if whole <= _DEC_ZERO:
        return 0.0
    return float(_q2((part / whole) * _DEC_HUNDRED))


def get_model_costing_profitability_report(
    *,
    factory_id=None,
    search=None,
    pricing_status='all',
    sort='profit_desc',
):
    """
    يحسب التكلفة والربحية الفعلية لكل موديل بدقة Decimal (ROUND_HALF_UP):
    - القماش + الإكسسوارات + الطباعة والتطريز + المكن والخياطة + التغليف.
    - العدد الفعلي للقطع (مخزن الإنتاج التام ← العد بعد المكن ← القص).
    - تكلفة القطعة، سعر البيع (من FinishedGoodsStock.unit_price)، صافي الربح، هامش الربح %،
      وإجمالي الربح المتوقع + تنبيهات missing_cost_warnings للبنود غير المسعّرة.
    """
    from .serializers import get_ext_id, compute_after_sewing_actual_pieces

    models_qs = (
        ModelItem.objects.filter(is_deleted=False)
        .select_related('factory', 'finished_goods_stock')
        .prefetch_related(
            'requirements__color__fabric',
            'accessories',
            'dispatches',
            'sewing_dispatches',
            'cutting_records',
        )
        .order_by('-created_at', '-id')
    )

    clean_factory = str(factory_id or '').strip()
    if clean_factory and clean_factory.lower() != 'all':
        if clean_factory.lower() == 'none':
            models_qs = models_qs.filter(factory__isnull=True)
        elif clean_factory.isdigit():
            models_qs = models_qs.filter(
                Q(factory_id=int(clean_factory)) | Q(factory__client_id=clean_factory)
            )
        else:
            models_qs = models_qs.filter(factory__client_id=clean_factory)

    clean_search = str(search or '').strip()
    if clean_search:
        models_qs = models_qs.filter(
            Q(model_code__icontains=clean_search)
            | Q(model_type__icontains=clean_search)
            | Q(factory__name__icontains=clean_search)
        )

    models_list = list(models_qs)
    model_ids = [m.id for m in models_list]
    code_to_model_id = {
        str(m.model_code or '').strip().lower(): m.id
        for m in models_list
        if m.model_code
    }

    # خريطة أسعار الإكسسوارات الحالية كاحتياطي إذا كان unit_price_snapshot = 0
    acc_by_ext = {}
    acc_by_pk = {}
    acc_by_code = {}
    for acc in Accessory.objects.all().only('id', 'client_id', 'code', 'price_per_unit'):
        acc_by_pk[str(acc.id)] = acc
        if acc.client_id:
            acc_by_ext[str(acc.client_id)] = acc
        if acc.code:
            acc_by_code[str(acc.code).strip().lower()] = acc

    # تجميع حركات القماش والإكسسوارات وخامات التغليف المرتبطة بالموديلات في استعلامات مجمّعة
    fabric_tx_by_model = defaultdict(list)
    acc_tx_by_model = defaultdict(list)
    pack_tx_by_model = defaultdict(list)

    if model_ids:
        for tx in (
            FabricTransaction.objects.select_related('color', 'fabric')
            .filter(
                Q(model_id__in=model_ids)
                | (Q(model__isnull=True) & ~Q(model_code_ref=''))
            )
            .order_by('id')
        ):
            mid = tx.model_id
            if mid is None:
                mid = code_to_model_id.get(str(tx.model_code_ref or '').strip().lower())
            if mid in code_to_model_id.values() or mid in model_ids:
                fabric_tx_by_model[mid].append(tx)

        for tx in (
            AccessoryTransaction.objects.select_related('accessory')
            .filter(
                Q(model_id__in=model_ids)
                | (Q(model__isnull=True) & ~Q(model_code_ref=''))
            )
            .order_by('id')
        ):
            mid = tx.model_id
            if mid is None:
                mid = code_to_model_id.get(str(tx.model_code_ref or '').strip().lower())
            if mid in code_to_model_id.values() or mid in model_ids:
                acc_tx_by_model[mid].append(tx)

        for tx in (
            PackagingMaterialTransaction.objects.select_related('size_rule__rule')
            .filter(operation='deduct')
            .filter(
                Q(model_id__in=model_ids)
                | (Q(model__isnull=True) & ~Q(model_code_ref=''))
            )
            .order_by('id')
        ):
            mid = tx.model_id
            if mid is None:
                mid = code_to_model_id.get(str(tx.model_code_ref or '').strip().lower())
            if mid in code_to_model_id.values() or mid in model_ids:
                pack_tx_by_model[mid].append(tx)

    rows = []
    for m in models_list:
        warnings = []

        # --------------------------------------------------------------
        # 1. تكلفة القماش (صافي المنصرف من حركات القص، أو المخطط احتياطياً)
        # --------------------------------------------------------------
        fabric_cost_raw = _DEC_ZERO
        fabric_items = []
        ftxs = fabric_tx_by_model.get(m.id, [])
        if ftxs:
            for tx in ftxs:
                op = str(tx.operation or '').strip().lower()
                amt = _to_dec(tx.amount)
                if amt <= _DEC_ZERO:
                    continue
                unit_price = _to_dec(tx.unit_price_snapshot)
                if unit_price <= _DEC_ZERO and tx.color_id:
                    unit_price = _to_dec(tx.color.price_per_unit)
                label = (
                    f"{tx.fabric.name if tx.fabric_id else 'قماش'} — "
                    f"{(tx.color.color_name or tx.color.color_code) if tx.color_id else ''}"
                ).strip(' —')
                if op == 'deduct':
                    line_val = amt * unit_price
                    fabric_cost_raw += line_val
                    if unit_price <= _DEC_ZERO:
                        warnings.append(f"سعر القماش غير محدد ({label})")
                    fabric_items.append({
                        'label': label,
                        'qty': float(_q2(amt)),
                        'unit_price': float(_q2(unit_price)),
                        'total': float(_q2(line_val)),
                        'operation': 'deduct',
                    })
                elif op == 'add':
                    line_val = amt * unit_price
                    fabric_cost_raw -= line_val
                    fabric_items.append({
                        'label': f"{label} (مرتجع فائض)",
                        'qty': float(_q2(-amt)),
                        'unit_price': float(_q2(unit_price)),
                        'total': float(_q2(-line_val)),
                        'operation': 'return',
                    })
            if fabric_cost_raw < _DEC_ZERO:
                fabric_cost_raw = _DEC_ZERO
        else:
            for req in m.requirements.all():
                qty = _to_dec(req.planned_quantity)
                if qty <= _DEC_ZERO:
                    continue
                unit_price = _to_dec(req.unit_price_snapshot)
                if unit_price <= _DEC_ZERO and req.color_id:
                    unit_price = _to_dec(req.color.price_per_unit)
                line_val = qty * unit_price
                fabric_cost_raw += line_val
                label = (
                    f"{req.color.fabric.name if (req.color_id and req.color.fabric_id) else 'قماش'} — "
                    f"{(req.color.color_name or req.color.color_code) if req.color_id else req.part_name}"
                ).strip(' —')
                if unit_price <= _DEC_ZERO:
                    warnings.append(f"سعر القماش غير محدد ({label})")
                fabric_items.append({
                    'label': label,
                    'qty': float(_q2(qty)),
                    'unit_price': float(_q2(unit_price)),
                    'total': float(_q2(line_val)),
                    'operation': 'planned',
                })

        fabric_cost = _q2(fabric_cost_raw)
        if fabric_cost <= _DEC_ZERO:
            warnings.append('تكلفة القماش = 0 (لم يُسجّل استهلاك أو سعر قماش)')

        # --------------------------------------------------------------
        # 2. تكلفة الإكسسوارات (المصروفة أو المخططة × سعر الوحدة)
        # --------------------------------------------------------------
        accessories_cost_raw = _DEC_ZERO
        accessory_items = []
        m_accs = list(m.accessories.all())
        if m_accs:
            for m_acc in m_accs:
                issued_q = _to_dec(m_acc.issued_quantity)
                planned_q = _to_dec(m_acc.planned_quantity)
                qty = issued_q if (m_acc.is_issued and issued_q > _DEC_ZERO) else planned_q
                if qty <= _DEC_ZERO:
                    continue
                unit_price = _to_dec(m_acc.unit_price_snapshot)
                if unit_price <= _DEC_ZERO:
                    ref_str = str(m_acc.accessory_id_ref or '').strip()
                    acc_obj = (
                        acc_by_ext.get(ref_str)
                        or acc_by_pk.get(ref_str)
                        or acc_by_code.get(str(m_acc.accessory_code or '').strip().lower())
                    )
                    if acc_obj is not None:
                        unit_price = _to_dec(acc_obj.price_per_unit)
                line_val = qty * unit_price
                accessories_cost_raw += line_val
                if unit_price <= _DEC_ZERO:
                    warnings.append(f"سعر الإكسسوار غير محدد ({m_acc.accessory_name})")
                accessory_items.append({
                    'label': m_acc.accessory_name,
                    'qty': float(qty.quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)),
                    'unit': m_acc.unit or 'قطعة',
                    'unit_price': float(_q2(unit_price)),
                    'total': float(_q2(line_val)),
                    'is_issued': bool(m_acc.is_issued),
                })
        else:
            for tx in acc_tx_by_model.get(m.id, []):
                op = str(tx.operation or '').strip().lower()
                amt = _to_dec(tx.amount)
                if amt <= _DEC_ZERO:
                    continue
                unit_price = _to_dec(tx.unit_price_snapshot)
                if unit_price <= _DEC_ZERO and tx.accessory_id:
                    unit_price = _to_dec(tx.accessory.price_per_unit)
                if op == 'deduct':
                    line_val = amt * unit_price
                    accessories_cost_raw += line_val
                    if unit_price <= _DEC_ZERO:
                        warnings.append(f"سعر الإكسسوار غير محدد ({tx.accessory_name or 'إكسسوار'})")
                    accessory_items.append({
                        'label': tx.accessory_name or (tx.accessory.name if tx.accessory_id else 'إكسسوار'),
                        'qty': float(amt.quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)),
                        'unit': tx.accessory.unit if tx.accessory_id else 'قطعة',
                        'unit_price': float(_q2(unit_price)),
                        'total': float(_q2(line_val)),
                        'is_issued': True,
                    })
                elif op == 'add':
                    accessories_cost_raw -= amt * unit_price
            if accessories_cost_raw < _DEC_ZERO:
                accessories_cost_raw = _DEC_ZERO

        accessories_cost = _q2(accessories_cost_raw)

        # --------------------------------------------------------------
        # 3. تكلفة الطباعة والتطريز
        # --------------------------------------------------------------
        printing_cost_raw = _DEC_ZERO
        print_items = []
        for disp in m.dispatches.all():
            is_received = str(disp.status or '') in RECEIVED_DISPATCH_STATUSES
            qty_int = int(disp.received_pieces or 0) if (is_received and int(disp.received_pieces or 0) > 0) else int(disp.pieces_count or 0)
            if qty_int <= 0:
                continue
            unit_price = _to_dec(disp.cost_per_piece)
            if unit_price <= _DEC_ZERO:
                unit_price = _to_dec(m.print_cost_per_piece)
            line_val = Decimal(qty_int) * unit_price
            printing_cost_raw += line_val
            if unit_price <= _DEC_ZERO:
                warnings.append(f"تكلفة الطباعة/التطريز غير محددة ({disp.print_house})")
            print_items.append({
                'workshop': disp.print_house,
                'print_type': disp.print_type or '',
                'qty': qty_int,
                'unit_price': float(_q2(unit_price)),
                'total': float(_q2(line_val)),
            })
        printing_cost = _q2(printing_cost_raw)

        # --------------------------------------------------------------
        # 4. تكلفة المكن والخياطة
        # --------------------------------------------------------------
        sewing_cost_raw = _DEC_ZERO
        sewing_items = []
        for sdisp in m.sewing_dispatches.all():
            is_received = str(sdisp.status or '') in RECEIVED_DISPATCH_STATUSES
            qty_int = int(sdisp.received_pieces or 0) if (is_received and int(sdisp.received_pieces or 0) > 0) else int(sdisp.pieces_count or 0)
            explicit_total = _to_dec(sdisp.total_cost)
            unit_price = _to_dec(sdisp.cost_per_piece)
            if explicit_total > _DEC_ZERO:
                line_val = explicit_total
                eff_unit = _q2(explicit_total / Decimal(qty_int)) if qty_int > 0 else unit_price
            else:
                line_val = Decimal(qty_int) * unit_price
                eff_unit = unit_price
            sewing_cost_raw += line_val
            if qty_int > 0 and line_val <= _DEC_ZERO:
                warnings.append(f"تكلفة ورشة المكن غير محددة ({sdisp.workshop_name})")
            sewing_items.append({
                'workshop': sdisp.workshop_name,
                'piece_label': sdisp.piece_label or sdisp.get_piece_type_display(),
                'qty': qty_int,
                'unit_price': float(_q2(eff_unit)),
                'total': float(_q2(line_val)),
            })
        sewing_cost = _q2(sewing_cost_raw)

        # --------------------------------------------------------------
        # 5. تكلفة التغليف (خامات التشغيل والتغليف المسعّرة)
        # --------------------------------------------------------------
        packaging_cost_raw = _DEC_ZERO
        packaging_items = []
        for ptx in pack_tx_by_model.get(m.id, []):
            amt = _to_dec(ptx.amount)
            if amt <= _DEC_ZERO:
                continue
            unit_price = _to_dec(ptx.price_per_unit)
            if unit_price <= _DEC_ZERO and ptx.size_rule_id:
                unit_price = _to_dec(ptx.size_rule.price_per_unit)
            line_val = amt * unit_price
            packaging_cost_raw += line_val
            mat_label = (
                ptx.size_rule.rule.label
                if (ptx.size_rule_id and ptx.size_rule.rule_id)
                else 'خامة تغليف'
            )
            if unit_price <= _DEC_ZERO:
                warnings.append(f"سعر خامة التغليف غير محدد ({mat_label})")
            packaging_items.append({
                'label': mat_label,
                'qty': float(_q2(amt)),
                'unit_price': float(_q2(unit_price)),
                'total': float(_q2(line_val)),
            })
        packaging_cost = _q2(packaging_cost_raw)

        # --------------------------------------------------------------
        # الإجمالي والعدد الفعلي للقطع وتكلفة القطعة والربحية
        # --------------------------------------------------------------
        total_cost = _q2(
            fabric_cost + accessories_cost + printing_cost + sewing_cost + packaging_cost
        )

        fgs = getattr(m, 'finished_goods_stock', None)
        actual_pieces = 0
        pieces_source = 'غير محدد'
        if fgs is not None and int(fgs.total_received_pieces or 0) > 0:
            actual_pieces = int(fgs.total_received_pieces)
            pieces_source = 'مخزن الإنتاج التام'
        else:
            after_sew = compute_after_sewing_actual_pieces(m)
            if after_sew > 0:
                actual_pieces = int(after_sew)
                pieces_source = 'العد بعد المكن'
            else:
                cut_total = int(m.total_cut_pieces or 0)
                if cut_total <= 0:
                    cut_total = sum(
                        int(cr.pieces_count or 0)
                        for cr in m.cutting_records.all()
                        if not cr.is_sub_cut
                    )
                if cut_total <= 0:
                    cut_total = int(m.target_cut_quantity or 0)
                if cut_total > 0:
                    actual_pieces = cut_total
                    pieces_source = 'القص'
                else:
                    warnings.append('العدد الفعلي للقطع غير مسجل (0 قطعة)')

        if actual_pieces > 0:
            cost_per_piece = _q2(total_cost / Decimal(actual_pieces))
        else:
            cost_per_piece = _DEC_ZERO.quantize(_DEC_TWO)

        selling_price = _q2(_to_dec(fgs.unit_price)) if fgs is not None else _DEC_ZERO.quantize(_DEC_TWO)
        is_priced = selling_price > _DEC_ZERO

        if is_priced:
            profit_per_piece = _q2(selling_price - cost_per_piece)
            profit_margin_percent = _q2((profit_per_piece / selling_price) * _DEC_HUNDRED)
            total_expected_profit = _q2(profit_per_piece * Decimal(actual_pieces))
            if profit_per_piece < _DEC_ZERO:
                profit_status = 'loss'
            elif profit_margin_percent < LOW_MARGIN_THRESHOLD_PCT:
                profit_status = 'low_margin'
            else:
                profit_status = 'healthy'
        else:
            profit_per_piece = None
            profit_margin_percent = None
            total_expected_profit = None
            profit_status = 'unpriced'
            warnings.append('سعر بيع القطعة لم يُحدد بعد في مخزن الإنتاج التام')

        # إزالة التكرار في التنبيهات مع الحفاظ على الترتيب
        dedup_warnings = list(dict.fromkeys(warnings))

        factory_obj = getattr(m, 'factory', None)
        row_data = {
            'model_id': get_ext_id(m),
            'model_pk': m.id,
            'model_code': m.model_code,
            'model_type': m.model_type or '',
            'model_image': m.image or '',
            'status': m.status or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'actual_pieces': actual_pieces,
            'pieces_source': pieces_source,
            'fabric_cost': float(fabric_cost),
            'accessories_cost': float(accessories_cost),
            'printing_cost': float(printing_cost),
            'sewing_cost': float(sewing_cost),
            'packaging_cost': float(packaging_cost),
            'total_cost': float(total_cost),
            'cost_per_piece': float(cost_per_piece),
            'selling_price': float(selling_price),
            'is_priced': is_priced,
            'profit_per_piece': float(profit_per_piece) if profit_per_piece is not None else None,
            'profit_margin_percent': float(profit_margin_percent) if profit_margin_percent is not None else None,
            'total_expected_profit': float(total_expected_profit) if total_expected_profit is not None else None,
            'profit_status': profit_status,
            'missing_cost_warnings': dedup_warnings,
            'cost_breakdown_pct': {
                'fabric': _pct(fabric_cost, total_cost),
                'accessories': _pct(accessories_cost, total_cost),
                'printing': _pct(printing_cost, total_cost),
                'sewing': _pct(sewing_cost, total_cost),
                'packaging': _pct(packaging_cost, total_cost),
            },
            'breakdown': {
                'fabric': fabric_items,
                'accessories': accessory_items,
                'printing': print_items,
                'sewing': sewing_items,
                'packaging': packaging_items,
            },
            'created_at': m.created_at.isoformat() if m.created_at else '',
        }
        rows.append(row_data)

    # فلترة حسب حالة التسعير
    clean_pricing = str(pricing_status or 'all').strip().lower()
    if clean_pricing == 'priced':
        rows = [r for r in rows if r['is_priced']]
    elif clean_pricing == 'unpriced':
        rows = [r for r in rows if not r['is_priced']]
    elif clean_pricing == 'loss_or_low':
        rows = [r for r in rows if r['profit_status'] in ('loss', 'low_margin')]
    elif clean_pricing == 'loss':
        rows = [r for r in rows if r['profit_status'] == 'loss']

    # الترتيب
    clean_sort = str(sort or 'profit_desc').strip().lower()
    if clean_sort == 'profit_desc':
        rows.sort(
            key=lambda r: (
                0 if r['is_priced'] else 1,
                -(r['total_expected_profit'] if r['total_expected_profit'] is not None else -10**12),
                -r['total_cost'],
            )
        )
    elif clean_sort == 'profit_asc':
        rows.sort(
            key=lambda r: (
                0 if r['is_priced'] else 1,
                (r['profit_per_piece'] if r['profit_per_piece'] is not None else 10**12),
                -r['cost_per_piece'],
            )
        )
    elif clean_sort == 'cost_desc':
        rows.sort(key=lambda r: (-r['cost_per_piece'], -r['total_cost']))
    elif clean_sort == 'margin_desc':
        rows.sort(
            key=lambda r: (
                0 if r['is_priced'] else 1,
                -(r['profit_margin_percent'] if r['profit_margin_percent'] is not None else -10**9),
            )
        )
    elif clean_sort == 'margin_asc':
        rows.sort(
            key=lambda r: (
                0 if r['is_priced'] else 1,
                (r['profit_margin_percent'] if r['profit_margin_percent'] is not None else 10**9),
            )
        )

    # بطاقات الملخص العلوية بدقة Decimal
    priced_rows = [r for r in rows if r['is_priced']]
    with_pieces_rows = [r for r in rows if r['actual_pieces'] > 0]

    avg_cost_per_piece = _DEC_ZERO.quantize(_DEC_TWO)
    if with_pieces_rows:
        sum_cpp = sum((_to_dec(r['cost_per_piece']) for r in with_pieces_rows), _DEC_ZERO)
        avg_cost_per_piece = _q2(sum_cpp / Decimal(len(with_pieces_rows)))

    avg_profit_margin = _DEC_ZERO.quantize(_DEC_TWO)
    if priced_rows:
        sum_margin = sum((_to_dec(r['profit_margin_percent']) for r in priced_rows), _DEC_ZERO)
        avg_profit_margin = _q2(sum_margin / Decimal(len(priced_rows)))

    top_profit_row = None
    if priced_rows:
        top_profit_row = max(
            priced_rows,
            key=lambda r: (
                _to_dec(r['total_expected_profit']),
                _to_dec(r['profit_per_piece']),
            ),
        )

    loss_rows = [r for r in priced_rows if r['profit_status'] == 'loss']
    loss_or_low_rows = [r for r in priced_rows if r['profit_status'] in ('loss', 'low_margin')]
    total_cost_all = _q2(sum((_to_dec(r['total_cost']) for r in rows), _DEC_ZERO))
    total_profit_all = _q2(sum((_to_dec(r['total_expected_profit']) for r in priced_rows), _DEC_ZERO))

    factories_list = [
        {'id': get_ext_id(fb), 'name': fb.name}
        for fb in FactoryBrand.objects.filter(is_active=True).order_by('name', 'id')
    ]

    return {
        'summary': {
            'models_count': len(rows),
            'priced_models_count': len(priced_rows),
            'unpriced_models_count': len(rows) - len(priced_rows),
            'avg_cost_per_piece': float(avg_cost_per_piece),
            'avg_profit_margin_percent': float(avg_profit_margin),
            'top_profit_model': (
                {
                    'model_id': top_profit_row['model_id'],
                    'model_code': top_profit_row['model_code'],
                    'factory_name': top_profit_row['factory_name'],
                    'profit_per_piece': top_profit_row['profit_per_piece'],
                    'profit_margin_percent': top_profit_row['profit_margin_percent'],
                    'total_expected_profit': top_profit_row['total_expected_profit'],
                }
                if top_profit_row
                else None
            ),
            'loss_models_count': len(loss_rows),
            'loss_or_low_margin_count': len(loss_or_low_rows),
            'low_margin_threshold_percent': float(LOW_MARGIN_THRESHOLD_PCT),
            'total_cost_all_models': float(total_cost_all),
            'total_expected_profit_all_models': float(total_profit_all),
        },
        'factories': factories_list,
        'models': rows,
        'generated_at': timezone.now().strftime('%Y-%m-%d %H:%M'),
    }
