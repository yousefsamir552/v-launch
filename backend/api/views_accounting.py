"""
نقاط نهاية قسم الحسابات المعزول (المرحلة الثانية + الدفعات والمرتجعات):
- CustomerViewSet: /api/accounting/customers/ (إدارة حسابات العملاء ونسب الخصم والأرصدة وكشف الحساب)
- CustomerPaymentViewSet: /api/accounting/payments/ (دفعات وتحصيلات العملاء وإلغاؤها)
- InvoiceViewSet: /api/accounting/invoices/ (الفواتير التسلسلية، بحث موديل المخزن التام،
  خصم ذري من FinishedGoodsStock، وإلغاء الفاتورة مع إرجاع المخزون التام).
- SalesReturnInvoiceViewSet: /api/accounting/returns/ (فواتير مرتجع المبيعات التسلسلية بدءاً من 2001،
  التحقق الصارم من مشتريات العميل، إرجاع ذري لمخزن الإنتاج التام، وإلغاء المرتجع).
"""
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import logging

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import (
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Max,
    OuterRef,
    Prefetch,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from .audit_utils import ACCOUNTING_AUDIT_SECTION
from .views_common import (
    AccountingSeason,
    AccountingSeasonSerializer,
    BadChequeDrawer,
    BadChequeDrawerSerializer,
    BasePermViewSet,
    CUSTOMER_ADJUSTMENT_START_NUMBER,
    CUSTOMER_PAYMENT_START_NUMBER,
    CanAccessAccounting,
    CanAccessAccountingCustomers,
    CanAccessAccountingCustomersOrAdmin,
    CanAccessAccountingInvoices,
    CanCancelAccountingInvoice,
    CanManageAccountingAdmin,
    Customer,
    CustomerAdjustment,
    CustomerAdjustmentSerializer,
    CustomerCheque,
    CustomerChequeSerializer,
    CustomerPayment,
    CustomerPaymentSerializer,
    CustomerSeasonOpeningBalance,
    CustomerSerializer,
    FactoryBrand,
    FinishedGoodsStock,
    GlobalSettings,
    INVOICE_START_NUMBER,
    Invoice,
    InvoiceItem,
    InvoiceSerializer,
    ModelItem,
    PAYMENT_COLLECTION_BATCH_START_NUMBER,
    PaymentCollectionBatch,
    PaymentCollectionBatchSerializer,
    SALES_RETURN_START_NUMBER,
    SalesReturnInvoice,
    SalesReturnInvoiceSerializer,
    SalesReturnItem,
    _safe_actor_user,
    clean_image_value,
    default_model_description,
    get_ext_id,
    is_sudo_profile,
    normalize_arabic_drawer_name,
    parse_bool_flag,
    resolve_by_id,
    resolve_request_user_profile,
    safe_actor_profile,
    set_audit_meta,
    upload_image_file,
)

logger = logging.getLogger(__name__)


_ARABIC_DIGITS_MAP = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')
_TWO_PLACES = Decimal('0.01')
CLOSED_SEASON_ERROR_MESSAGE = 'هذا الموسم مُقفل ومؤرشف للقراءة فقط'


def _get_current_season():
    """يرجع الموسم الحالي النشط (is_current=True)، أو ينشئ الموسم الافتراضي إذا لم يوجد أي موسم."""
    season = AccountingSeason.objects.filter(is_current=True).first()
    if season is not None:
        return season
    if not AccountingSeason.objects.exists():
        season = AccountingSeason.objects.create(
            client_id='season-initial',
            name='الموسم الحالي',
            start_date=date.today(),
            status=AccountingSeason.STATUS_OPEN,
            is_current=True,
        )
        return season
    # fallback: أقدم/أحدث موسم مفتوح إن وُجد بدون علامة is_current
    open_season = AccountingSeason.objects.filter(
        status=AccountingSeason.STATUS_OPEN
    ).order_by('-start_date', '-id').first()
    if open_season is not None:
        open_season.is_current = True
        open_season.save(update_fields=['is_current'])
        return open_season
    return None


def _resolve_filter_season(request):
    """
    يحلل معامل `?season_id=` للفلترة:
    - إذا مُرِّر `season_id=all` يرجع `(None, None)` (بدون تقييد موسم).
    - إذا مُرِّر `season_id=<id>` يتحقق من وجود الموسم وإلا يرجع خطأ.
    - إذا لم يُمرَّر يرجع الموسم الحالي النشط افتراضياً.
    """
    raw = ''
    if request is not None:
        raw = (request.query_params.get('season_id') or '').strip()
    if not raw:
        return _get_current_season(), None
    if raw.lower() == 'all':
        return None, None
    season = resolve_by_id(AccountingSeason, raw)
    if season is None:
        return None, 'الموسم المالي المحدد غير موجود.'
    return season, None


def _resolve_write_season(data):
    """
    يحدد الموسم المستهدف لعمليات الإنشاء (فاتورة / مرتجع / دفعة):
    - إذا لم يُمرَّر `season_id` يُربط تلقائياً بالموسم المفتوح الحالي (`is_current=True`).
    - إذا كان الموسم مقفلاً (`closed`) يُرجع رسالة المنع الصريحة.
    """
    raw = data.get('season_id') if isinstance(data, dict) else None
    if raw in (None, '') and isinstance(data, dict):
        raw = data.get('season')
    if raw not in (None, ''):
        season = resolve_by_id(AccountingSeason, raw)
        if season is None:
            return None, 'الموسم المالي المحدد غير موجود.'
    else:
        season = _get_current_season()
        if season is None:
            return None, 'لا يوجد موسم مالي مفتوح حالياً. يرجى فتح موسم جديد أولاً.'
    if season.status == AccountingSeason.STATUS_CLOSED:
        return None, CLOSED_SEASON_ERROR_MESSAGE
    return season, None


def _build_seasons_stats_map(season_ids):
    """حساب إحصائيات المواسم المالية بدون N+1 (4 استعلامات مجمّعة فقط)."""
    ids = [int(sid) for sid in season_ids if sid is not None]
    stats_map = {
        sid: {
            'active_customers_count': 0,
            'invoices_count': 0,
            'returns_count': 0,
            'payments_count': 0,
            'adjustments_count': 0,
            'total_opening_balance': Decimal('0.00'),
            'total_invoices': Decimal('0.00'),
            'total_returns': Decimal('0.00'),
            'total_payments': Decimal('0.00'),
            'total_adjustments': Decimal('0.00'),
            'net_balances': Decimal('0.00'),
        }
        for sid in ids
    }
    if not ids:
        return stats_map

    active_customers_by_season = {sid: set() for sid in ids}

    for row in (
        CustomerSeasonOpeningBalance.objects.filter(season_id__in=ids)
        .values('season_id')
        .annotate(total=Coalesce(Sum('opening_balance'), Value(Decimal('0.00'))))
    ):
        sid = row['season_id']
        stats_map[sid]['total_opening_balance'] = _quantize_money(
            Decimal(str(row['total'] or '0.00'))
        )

    for sid, cid in (
        CustomerSeasonOpeningBalance.objects.filter(season_id__in=ids)
        .exclude(opening_balance=Decimal('0.00'))
        .values_list('season_id', 'customer_id')
        .distinct()
    ):
        active_customers_by_season[sid].add(cid)

    for row in (
        Invoice.objects.filter(season_id__in=ids, status=Invoice.STATUS_ACTIVE)
        .values('season_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('total_amount'), Value(Decimal('0.00'))),
        )
    ):
        sid = row['season_id']
        stats_map[sid]['invoices_count'] = int(row['c'] or 0)
        stats_map[sid]['total_invoices'] = _quantize_money(
            Decimal(str(row['total'] or '0.00'))
        )

    for sid, cid in (
        Invoice.objects.filter(season_id__in=ids, status=Invoice.STATUS_ACTIVE)
        .values_list('season_id', 'customer_id')
        .distinct()
    ):
        active_customers_by_season[sid].add(cid)

    for row in (
        SalesReturnInvoice.objects.filter(
            season_id__in=ids, status=SalesReturnInvoice.STATUS_ACTIVE
        )
        .values('season_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('total_amount'), Value(Decimal('0.00'))),
        )
    ):
        sid = row['season_id']
        stats_map[sid]['returns_count'] = int(row['c'] or 0)
        stats_map[sid]['total_returns'] = _quantize_money(
            Decimal(str(row['total'] or '0.00'))
        )

    for sid, cid in (
        SalesReturnInvoice.objects.filter(
            season_id__in=ids, status=SalesReturnInvoice.STATUS_ACTIVE
        )
        .values_list('season_id', 'customer_id')
        .distinct()
    ):
        active_customers_by_season[sid].add(cid)

    for row in (
        CustomerPayment.objects.filter(
            season_id__in=ids, status=CustomerPayment.STATUS_ACTIVE
        )
        .values('season_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
        )
    ):
        sid = row['season_id']
        stats_map[sid]['payments_count'] = int(row['c'] or 0)
        stats_map[sid]['total_payments'] = _quantize_money(
            Decimal(str(row['total'] or '0.00'))
        )

    for sid, cid in (
        CustomerPayment.objects.filter(
            season_id__in=ids, status=CustomerPayment.STATUS_ACTIVE
        )
        .values_list('season_id', 'customer_id')
        .distinct()
    ):
        active_customers_by_season[sid].add(cid)

    for row in (
        CustomerAdjustment.objects.filter(
            season_id__in=ids, status=CustomerAdjustment.STATUS_ACTIVE
        )
        .values('season_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
        )
    ):
        sid = row['season_id']
        stats_map[sid]['adjustments_count'] = int(row['c'] or 0)
        stats_map[sid]['total_adjustments'] = _quantize_money(
            Decimal(str(row['total'] or '0.00'))
        )

    for sid, cid in (
        CustomerAdjustment.objects.filter(
            season_id__in=ids, status=CustomerAdjustment.STATUS_ACTIVE
        )
        .values_list('season_id', 'customer_id')
        .distinct()
    ):
        active_customers_by_season[sid].add(cid)

    for sid in ids:
        st = stats_map[sid]
        st['active_customers_count'] = len(active_customers_by_season[sid])
        st['net_balances'] = _quantize_money(
            st['total_opening_balance']
            + st['total_invoices']
            - st['total_returns']
            - st['total_payments']
            - st['total_adjustments']
        )

    return stats_map


def _compute_season_closing_rows(season: AccountingSeason):
    """
    حساب أرصدة تقفيل الموسم لكل عميل لديه رصيد أول مدة أو حركات فعّالة في هذا الموسم:
      opening_balance + total_invoices - total_returns - total_payments = closing_balance
    """
    opening_map = {}
    for ob in CustomerSeasonOpeningBalance.objects.filter(season=season).select_related(
        'carried_from_season'
    ):
        opening_map[ob.customer_id] = _quantize_money(
            Decimal(str(ob.opening_balance or '0.00'))
        )

    inv_map = {}
    inv_count_map = {}
    for row in (
        Invoice.objects.filter(season=season, status=Invoice.STATUS_ACTIVE)
        .values('customer_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('total_amount'), Value(Decimal('0.00'))),
        )
    ):
        inv_map[row['customer_id']] = _quantize_money(Decimal(str(row['total'] or '0.00')))
        inv_count_map[row['customer_id']] = int(row['c'] or 0)

    ret_map = {}
    ret_count_map = {}
    for row in (
        SalesReturnInvoice.objects.filter(
            season=season, status=SalesReturnInvoice.STATUS_ACTIVE
        )
        .values('customer_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('total_amount'), Value(Decimal('0.00'))),
        )
    ):
        ret_map[row['customer_id']] = _quantize_money(Decimal(str(row['total'] or '0.00')))
        ret_count_map[row['customer_id']] = int(row['c'] or 0)

    pay_map = {}
    pay_count_map = {}
    for row in (
        CustomerPayment.objects.filter(
            season=season, status=CustomerPayment.STATUS_ACTIVE
        )
        .values('customer_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
        )
    ):
        pay_map[row['customer_id']] = _quantize_money(Decimal(str(row['total'] or '0.00')))
        pay_count_map[row['customer_id']] = int(row['c'] or 0)

    adj_map = {}
    adj_count_map = {}
    for row in (
        CustomerAdjustment.objects.filter(
            season=season, status=CustomerAdjustment.STATUS_ACTIVE
        )
        .values('customer_id')
        .annotate(
            c=Count('id'),
            total=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
        )
    ):
        adj_map[row['customer_id']] = _quantize_money(Decimal(str(row['total'] or '0.00')))
        adj_count_map[row['customer_id']] = int(row['c'] or 0)

    customer_ids = (
        {cid for cid, val in opening_map.items() if val != Decimal('0.00')}
        | set(inv_map.keys())
        | set(ret_map.keys())
        | set(pay_map.keys())
        | set(adj_map.keys())
    )

    customers = list(Customer.objects.filter(pk__in=customer_ids).order_by('name', 'id'))
    rows = []
    for cust in customers:
        opening = opening_map.get(cust.pk, Decimal('0.00'))
        total_inv = inv_map.get(cust.pk, Decimal('0.00'))
        total_ret = ret_map.get(cust.pk, Decimal('0.00'))
        total_pay = pay_map.get(cust.pk, Decimal('0.00'))
        total_adj = adj_map.get(cust.pk, Decimal('0.00'))
        closing = _quantize_money(opening + total_inv - total_ret - total_pay - total_adj)

        if closing > Decimal('0.00'):
            bal_status = 'debit'
            bal_status_label = 'مدين (عليه لنا)'
        elif closing < Decimal('0.00'):
            bal_status = 'credit'
            bal_status_label = 'دائن (ليه عندنا)'
        else:
            bal_status = 'settled'
            bal_status_label = 'متصفر'

        rows.append({
            'customer': cust,
            'customer_id': get_ext_id(cust),
            'customer_db_id': cust.pk,
            'customer_name': cust.name,
            'customer_phone': cust.phone or '',
            'opening_balance': opening,
            'total_invoices': total_inv,
            'total_returns': total_ret,
            'total_payments': total_pay,
            'total_adjustments': total_adj,
            'closing_balance': closing,
            'balance_status': bal_status,
            'balance_status_label': bal_status_label,
            'invoices_count': inv_count_map.get(cust.pk, 0),
            'returns_count': ret_count_map.get(cust.pk, 0),
            'payments_count': pay_count_map.get(cust.pk, 0),
            'adjustments_count': adj_count_map.get(cust.pk, 0),
        })

    rows.sort(key=lambda r: (-abs(r['closing_balance']), r['customer_name']))
    return rows


def _to_latin_digits(value) -> str:
    return str(value if value is not None else '').translate(_ARABIC_DIGITS_MAP)


def _quantize_money(value: Decimal) -> Decimal:
    return value.quantize(_TWO_PLACES, rounding=ROUND_HALF_UP)


def _parse_discount_percentage(raw_value, *, required: bool = True):
    """تحليل والتحقق من نسبة الخصم % (من 0 إلى 100 بدقة منزلتين)."""
    if raw_value is None or str(raw_value).strip() == '':
        if required:
            return None, 'نسبة الخصم % مطلوبة (يمكن إدخال 0 إذا لم يوجد خصم).'
        return Decimal('0.00'), None
    cleaned = _to_latin_digits(raw_value).strip().replace('%', '')
    try:
        parsed = Decimal(cleaned)
        if not parsed.is_finite():
            raise InvalidOperation
    except (InvalidOperation, ValueError, TypeError):
        return None, 'نسبة الخصم % يجب أن تكون رقماً صالحاً بين 0 و 100.'
    if parsed < Decimal('0') or parsed > Decimal('100'):
        return None, 'نسبة الخصم % يجب أن تكون بين 0 و 100.'
    return _quantize_money(parsed), None


def _compute_next_invoice_number() -> int:
    max_num = Invoice.objects.aggregate(m=Max('invoice_number')).get('m')
    if max_num is None or int(max_num) < INVOICE_START_NUMBER:
        return INVOICE_START_NUMBER
    return int(max_num) + 1


def _compute_next_return_number() -> int:
    max_num = SalesReturnInvoice.objects.aggregate(m=Max('return_number')).get('m')
    if max_num is None or int(max_num) < SALES_RETURN_START_NUMBER:
        return SALES_RETURN_START_NUMBER
    return int(max_num) + 1


def _compute_next_payment_number() -> int:
    max_num = CustomerPayment.objects.aggregate(m=Max('payment_number')).get('m')
    if max_num is None or int(max_num) < CUSTOMER_PAYMENT_START_NUMBER:
        return CUSTOMER_PAYMENT_START_NUMBER
    return int(max_num) + 1


def _parse_positive_money(raw_value, field_label: str = 'المبلغ'):
    """تحليل مبلغ مالي موجب بدقة Decimal (أكبر من صفر)."""
    if raw_value is None or str(raw_value).strip() == '':
        return None, f'{field_label} مطلوب.'
    cleaned = _to_latin_digits(raw_value).strip().replace(',', '')
    try:
        parsed = Decimal(cleaned)
        if not parsed.is_finite():
            raise InvalidOperation
    except (InvalidOperation, ValueError, TypeError):
        return None, f'{field_label} يجب أن يكون رقماً صالحاً.'
    if parsed <= Decimal('0'):
        return None, f'{field_label} يجب أن يكون أكبر من صفر.'
    return _quantize_money(parsed), None


def _get_customer_model_return_stats(customer: Customer, model_item: ModelItem):
    """
    حساب مشتريات ومرتجعات عميل معيّن من موديل معيّن في المستندات الفعّالة فقط.
    يرجع:
      - total_purchased_pieces
      - total_returned_pieces
      - returnable_pieces
      - latest_invoice_item (آخر بند فاتورة فعّالة لهذا العميل وللموديل نفسه)
    """
    purchased_agg = InvoiceItem.objects.filter(
        invoice__customer=customer,
        invoice__status=Invoice.STATUS_ACTIVE,
        model_item=model_item,
    ).aggregate(total=Sum('quantity_pieces'))
    total_purchased = int(purchased_agg.get('total') or 0)

    returned_agg = SalesReturnItem.objects.filter(
        sales_return__customer=customer,
        sales_return__status=SalesReturnInvoice.STATUS_ACTIVE,
        model_item=model_item,
    ).aggregate(total=Sum('quantity_pieces'))
    total_returned = int(returned_agg.get('total') or 0)

    latest_item = (
        InvoiceItem.objects.select_related('invoice')
        .filter(
            invoice__customer=customer,
            invoice__status=Invoice.STATUS_ACTIVE,
            model_item=model_item,
        )
        .order_by('-invoice__invoice_date', '-invoice__invoice_number', '-id')
        .first()
    )

    return {
        'total_purchased_pieces': total_purchased,
        'total_returned_pieces': total_returned,
        'returnable_pieces': total_purchased - total_returned,
        'latest_invoice_item': latest_item,
    }


class AccountingSeasonViewSet(BasePermViewSet):
    """
    إدارة المواسم المالية وتقفيل المواسم وترحيل الأرصدة (`/api/accounting/seasons/`):
    - `GET /api/accounting/seasons/`: قائمة المواسم مع إحصائيات ملخصة لكل موسم.
    - `POST /api/accounting/seasons/`: فتح موسم مالي جديد.
    - `POST /api/accounting/seasons/<id>/set-current/`: تعيين موسم مفتوح كموسم نشط حالي.
    - `GET /api/accounting/seasons/<id>/closing-preview/`: معاينة أرصدة تقفيل الموسم لكل عميل.
    - `POST /api/accounting/seasons/<id>/close/`: تقفيل ذري للموسم وترحيل الأرصدة أو تصفية العملاء المختارين.
    """

    queryset = AccountingSeason.objects.select_related('created_by', 'closed_by')
    serializer_class = AccountingSeasonSerializer
    permission_classes = [CanAccessAccounting]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'موسم مالي'
    http_method_names = ['get', 'post', 'patch', 'head', 'options']

    def get_permissions(self):
        action_name = getattr(self, 'action', None)
        if action_name in ('create', 'update', 'partial_update', 'set_current', 'close_season'):
            return [CanManageAccountingAdmin()]
        if action_name == 'closing_preview':
            return [CanAccessAccountingCustomersOrAdmin()]
        return [CanAccessAccounting()]

    def list(self, request, *args, **kwargs):
        _get_current_season()
        seasons = list(
            self.get_queryset().order_by('-is_current', '-start_date', '-id')
        )
        stats_map = _build_seasons_stats_map([s.pk for s in seasons])
        serializer = AccountingSeasonSerializer(
            seasons,
            many=True,
            context={'request': request, 'season_stats_map': stats_map},
        )
        return Response(serializer.data)

    def retrieve(self, request, *args, **kwargs):
        obj = self.get_object()
        stats_map = _build_seasons_stats_map([obj.pk])
        serializer = AccountingSeasonSerializer(
            obj, context={'request': request, 'season_stats_map': stats_map}
        )
        return Response(serializer.data)

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            name = str(data.get('name') or '').strip()
            if not name:
                return Response(
                    {'detail': 'اسم الموسم المالي مطلوب.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            raw_start = (data.get('start_date') or '').strip() if data.get('start_date') else ''
            if raw_start:
                start_date = parse_date(_to_latin_digits(raw_start))
                if start_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ البداية غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                start_date = date.today()

            raw_end = (data.get('end_date') or '').strip() if data.get('end_date') else ''
            end_date = None
            if raw_end:
                end_date = parse_date(_to_latin_digits(raw_end))
                if end_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ النهاية غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if end_date < start_date:
                    return Response(
                        {'detail': 'تاريخ النهاية لا يمكن أن يكون قبل تاريخ البداية.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            notes = str(data.get('notes') or '').strip()
            wants_current = parse_bool_flag(
                data.get('set_as_current')
                if 'set_as_current' in data
                else data.get('is_current'),
                default=False,
            )

            with transaction.atomic():
                GlobalSettings.objects.select_for_update(of=('self',)).get(
                    pk=GlobalSettings.get_solo().pk
                )
                has_any_current = AccountingSeason.objects.filter(
                    is_current=True
                ).exists()
                make_current = wants_current or not has_any_current
                if make_current:
                    AccountingSeason.objects.filter(is_current=True).update(
                        is_current=False
                    )
                season = AccountingSeason.objects.create(
                    name=name[:255],
                    start_date=start_date,
                    end_date=end_date,
                    status=AccountingSeason.STATUS_OPEN,
                    is_current=make_current,
                    notes=notes,
                    created_by=actor,
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=season.name,
                details=(
                    f"فتح موسم مالي جديد: {season.name} (تاريخ البداية: {season.start_date.isoformat()})"
                    + (" — تم تعيينه كموسم حالي نشط" if season.is_current else "")
                ),
                changes=[
                    {'field': 'name', 'label': 'اسم الموسم', 'old': '—', 'new': season.name},
                    {'field': 'start_date', 'label': 'تاريخ البداية', 'old': '—', 'new': season.start_date.isoformat()},
                    {'field': 'is_current', 'label': 'الموسم الحالي', 'old': '—', 'new': 'نعم' if season.is_current else 'لا'},
                ],
            )

            stats_map = _build_seasons_stats_map([season.pk])
            return Response(
                AccountingSeasonSerializer(
                    season, context={'request': request, 'season_stats_map': stats_map}
                ).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in AccountingSeasonViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    def partial_update(self, request, *args, **kwargs):
        target = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        changes = []
        with transaction.atomic():
            obj = AccountingSeason.objects.select_for_update(of=('self',)).get(pk=target.pk)
            if obj.status == AccountingSeason.STATUS_CLOSED:
                return Response(
                    {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if 'name' in data:
                new_name = str(data.get('name') or '').strip()
                if not new_name:
                    return Response(
                        {'detail': 'اسم الموسم المالي مطلوب.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_name[:255] != obj.name:
                    changes.append({'field': 'name', 'label': 'اسم الموسم', 'old': obj.name, 'new': new_name[:255]})
                    obj.name = new_name[:255]
            if 'notes' in data:
                new_notes = str(data.get('notes') or '').strip()
                if new_notes != (obj.notes or ''):
                    changes.append({'field': 'notes', 'label': 'ملاحظات', 'old': obj.notes or '—', 'new': new_notes or '—'})
                    obj.notes = new_notes
            if 'start_date' in data and data.get('start_date'):
                parsed_start = parse_date(_to_latin_digits(str(data.get('start_date')).strip()))
                if parsed_start is None:
                    return Response(
                        {'detail': 'صيغة تاريخ البداية غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if parsed_start != obj.start_date:
                    changes.append({'field': 'start_date', 'label': 'تاريخ البداية', 'old': str(obj.start_date), 'new': str(parsed_start)})
                    obj.start_date = parsed_start
            obj.save()
        if changes:
            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='update',
                target_name=obj.name,
                details=f"تعديل بيانات الموسم المالي: {obj.name}",
                changes=changes,
            )
        stats_map = _build_seasons_stats_map([obj.pk])
        return Response(
            AccountingSeasonSerializer(
                obj, context={'request': request, 'season_stats_map': stats_map}
            ).data
        )

    @action(detail=True, methods=['post'], url_path='set-current')
    def set_current(self, request, pk=None):
        """تعيين موسم مفتوح كموسم حالي نشط (`is_current=True`)."""
        obj = self.get_object()
        with transaction.atomic():
            GlobalSettings.objects.select_for_update(of=('self',)).get(
                pk=GlobalSettings.get_solo().pk
            )
            season = AccountingSeason.objects.select_for_update(of=('self',)).get(pk=obj.pk)
            if season.status == AccountingSeason.STATUS_CLOSED:
                return Response(
                    {'detail': 'لا يمكن تعيين موسم مُقفل كموسم حالي نشط.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            AccountingSeason.objects.filter(is_current=True).exclude(pk=season.pk).update(
                is_current=False
            )
            season.is_current = True
            season.save(update_fields=['is_current'])

        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='status_change',
            target_name=season.name,
            details=f"تعيين الموسم المالي «{season.name}» كموسم حالي نشط",
            changes=[
                {'field': 'is_current', 'label': 'الموسم الحالي', 'old': 'لا', 'new': 'نعم'},
            ],
        )

        stats_map = _build_seasons_stats_map([season.pk])
        return Response(
            AccountingSeasonSerializer(
                season, context={'request': request, 'season_stats_map': stats_map}
            ).data
        )

    @action(detail=True, methods=['get'], url_path='closing-preview')
    def closing_preview(self, request, pk=None):
        """
        معاينة تقفيل الموسم المالي:
        تحسب لكل عميل: opening_balance + total_invoices - total_returns - total_payments = closing_balance
        مع توضيح الحالة (مدين / دائن / متصفر).
        """
        season = self.get_object()
        rows = _compute_season_closing_rows(season)

        total_opening = Decimal('0.00')
        total_invoices = Decimal('0.00')
        total_returns = Decimal('0.00')
        total_payments = Decimal('0.00')
        total_adjustments = Decimal('0.00')
        total_debit = Decimal('0.00')
        total_credit = Decimal('0.00')
        net_closing = Decimal('0.00')
        debit_count = 0
        credit_count = 0
        settled_count = 0
        non_zero_count = 0

        customers_payload = []
        for r in rows:
            total_opening += r['opening_balance']
            total_invoices += r['total_invoices']
            total_returns += r['total_returns']
            total_payments += r['total_payments']
            total_adjustments += r['total_adjustments']
            net_closing += r['closing_balance']
            if r['closing_balance'] > Decimal('0.00'):
                total_debit += r['closing_balance']
                debit_count += 1
                non_zero_count += 1
            elif r['closing_balance'] < Decimal('0.00'):
                total_credit += abs(r['closing_balance'])
                credit_count += 1
                non_zero_count += 1
            else:
                settled_count += 1

            customers_payload.append({
                'customer_id': r['customer_id'],
                'customer_db_id': r['customer_db_id'],
                'customer_name': r['customer_name'],
                'customer_phone': r['customer_phone'],
                'opening_balance': float(r['opening_balance']),
                'total_invoices': float(r['total_invoices']),
                'total_returns': float(r['total_returns']),
                'total_payments': float(r['total_payments']),
                'total_adjustments': float(r['total_adjustments']),
                'closing_balance': float(r['closing_balance']),
                'balance_status': r['balance_status'],
                'balance_status_label': r['balance_status_label'],
                'invoices_count': r['invoices_count'],
                'returns_count': r['returns_count'],
                'payments_count': r['payments_count'],
                'adjustments_count': r['adjustments_count'],
            })

        other_open_seasons = list(
            AccountingSeason.objects.filter(status=AccountingSeason.STATUS_OPEN)
            .exclude(pk=season.pk)
            .order_by('-start_date', '-id')
        )
        stats_map = _build_seasons_stats_map([season.pk] + [s.pk for s in other_open_seasons])

        return Response({
            'season': AccountingSeasonSerializer(
                season, context={'request': request, 'season_stats_map': stats_map}
            ).data,
            'open_target_seasons': AccountingSeasonSerializer(
                other_open_seasons,
                many=True,
                context={'request': request, 'season_stats_map': stats_map},
            ).data,
            'customers': customers_payload,
            'summary': {
                'total_customers': len(customers_payload),
                'non_zero_customers': non_zero_count,
                'debit_customers_count': debit_count,
                'credit_customers_count': credit_count,
                'settled_customers_count': settled_count,
                'total_opening_balance': float(_quantize_money(total_opening)),
                'total_invoices': float(_quantize_money(total_invoices)),
                'total_returns': float(_quantize_money(total_returns)),
                'total_payments': float(_quantize_money(total_payments)),
                'total_adjustments': float(_quantize_money(total_adjustments)),
                'total_debit_balances': float(_quantize_money(total_debit)),
                'total_credit_balances': float(_quantize_money(total_credit)),
                'net_closing_balance': float(_quantize_money(net_closing)),
            },
        })

    @action(detail=True, methods=['post'], url_path='close')
    def close_season(self, request, pk=None):
        """
        تقفيل ذري للموسم المالي (`transaction.atomic()`):
        - ينشئ الموسم الجديد (`next_season_name` + `next_season_start_date`) أو يستخدم `next_season_id`.
        - لكل عميل رصيده الختامي != 0:
          - إذا كان ضمن `settled_customers`: يُسجّل له قيد/دفعة تصفية نهائية في الموسم المُقفل ليصبح رصيده 0 ولا يُرحّل.
          - وإلا (الافتراضي): يُرحّل رصيده الختامي تلقائياً كـ `CustomerSeasonOpeningBalance` في الموسم الجديد.
        - يُقفل الموسم (`status='closed'`, `is_current=False`, `closed_at=now`) ويُفعّل الموسم الجديد (`is_current=True`).
        """
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            next_season_id = data.get('next_season_id')
            next_season_name = str(data.get('next_season_name') or '').strip()
            next_season_notes = str(data.get('next_season_notes') or '').strip()

            raw_next_start = (
                str(data.get('next_season_start_date') or '').strip()
                if data.get('next_season_start_date')
                else ''
            )
            if raw_next_start:
                next_season_start_date = parse_date(_to_latin_digits(raw_next_start))
                if next_season_start_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ بداية الموسم الجديد غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                next_season_start_date = date.today()

            raw_end_date = (
                str(data.get('end_date') or '').strip() if data.get('end_date') else ''
            )
            if raw_end_date:
                close_end_date = parse_date(_to_latin_digits(raw_end_date))
                if close_end_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ نهاية الموسم غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                close_end_date = date.today()

            if not next_season_id and not next_season_name:
                return Response(
                    {'detail': 'يرجى إدخال اسم الموسم الجديد أو اختيار موسم مفتوح جاهز للترحيل إليه.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            settlement_method = str(
                data.get('settlement_method') or CustomerPayment.METHOD_CASH
            ).strip().lower()
            valid_methods = {m[0] for m in CustomerPayment.METHOD_CHOICES}
            if settlement_method not in valid_methods:
                settlement_method = CustomerPayment.METHOD_CASH

            raw_settled = data.get('settled_customers') or []
            if not isinstance(raw_settled, list):
                return Response(
                    {'detail': 'حقل settled_customers يجب أن يكون قائمة بمعرفات العملاء.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            settled_customer_pks = set()
            for raw_cid in raw_settled:
                cust = resolve_by_id(Customer, raw_cid)
                if cust is not None:
                    settled_customer_pks.add(cust.pk)

            with transaction.atomic():
                GlobalSettings.objects.select_for_update(of=('self',)).get(
                    pk=GlobalSettings.get_solo().pk
                )
                season = AccountingSeason.objects.select_for_update(of=('self',)).get(pk=obj.pk)
                if season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': 'هذا الموسم مُقفل بالفعل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if next_season_id:
                    resolved_next = resolve_by_id(AccountingSeason, next_season_id)
                    if resolved_next is None:
                        return Response(
                            {'detail': 'الموسم الجديد المحدد غير موجود.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if resolved_next.pk == season.pk:
                        return Response(
                            {'detail': 'لا يمكن ترحيل الأرصدة إلى نفس الموسم الجاري تقفيله.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    next_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                        pk=resolved_next.pk
                    )
                    if next_season.status == AccountingSeason.STATUS_CLOSED:
                        return Response(
                            {'detail': 'لا يمكن الترحيل إلى موسم مُقفل. يرجى اختيار موسم مفتوح.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                else:
                    next_season = AccountingSeason.objects.create(
                        name=next_season_name[:255],
                        start_date=next_season_start_date,
                        status=AccountingSeason.STATUS_OPEN,
                        is_current=False,
                        notes=next_season_notes,
                        created_by=actor,
                    )

                closing_rows = _compute_season_closing_rows(season)

                latest_pay = (
                    CustomerPayment.objects.select_for_update(of=('self',))
                    .order_by('-payment_number')
                    .first()
                )
                if (
                    latest_pay is None
                    or int(latest_pay.payment_number) < CUSTOMER_PAYMENT_START_NUMBER
                ):
                    next_pay_num = CUSTOMER_PAYMENT_START_NUMBER
                else:
                    next_pay_num = int(latest_pay.payment_number) + 1

                carried_count = 0
                settled_count = 0
                carried_net_balance = Decimal('0.00')
                carried_debit_total = Decimal('0.00')
                carried_credit_total = Decimal('0.00')
                settled_net_balance = Decimal('0.00')
                settled_payments_count = 0

                for row in closing_rows:
                    closing_bal = row['closing_balance']
                    if closing_bal == Decimal('0.00'):
                        continue

                    cust = row['customer']
                    if cust.pk in settled_customer_pks:
                        direction_note = (
                            'تحصيل رصيد مدين وتصفية نهائية'
                            if closing_bal > Decimal('0.00')
                            else 'رد رصيد دائن للعميل وتصفية نهائية'
                        )
                        CustomerPayment.objects.create(
                            payment_number=next_pay_num,
                            customer=cust,
                            season=season,
                            payment_date=close_end_date,
                            amount=closing_bal,
                            payment_method=settlement_method,
                            reference_number=f'CLOSE-{season.pk}',
                            notes=f'{direction_note} عند تقفيل موسم {season.name}',
                            status=CustomerPayment.STATUS_ACTIVE,
                            created_by=actor,
                        )
                        next_pay_num += 1
                        settled_count += 1
                        settled_payments_count += 1
                        settled_net_balance += closing_bal
                    else:
                        existing_ob = (
                            CustomerSeasonOpeningBalance.objects.select_for_update(of=('self',))
                            .filter(season=next_season, customer=cust)
                            .first()
                        )
                        if existing_ob is not None:
                            existing_ob.opening_balance = _quantize_money(
                                existing_ob.opening_balance + closing_bal
                            )
                            existing_ob.carried_from_season = season
                            existing_ob.notes = (
                                f"{existing_ob.notes} | مرحّل من موسم {season.name}"
                                if existing_ob.notes
                                else f"رصيد مرحّل من موسم {season.name}"
                            )
                            existing_ob.save(
                                update_fields=['opening_balance', 'carried_from_season', 'notes']
                            )
                        else:
                            CustomerSeasonOpeningBalance.objects.create(
                                season=next_season,
                                customer=cust,
                                opening_balance=closing_bal,
                                carried_from_season=season,
                                notes=f"رصيد مرحّل من موسم {season.name}",
                            )
                        carried_count += 1
                        carried_net_balance += closing_bal
                        if closing_bal > Decimal('0.00'):
                            carried_debit_total += closing_bal
                        else:
                            carried_credit_total += abs(closing_bal)

                season.status = AccountingSeason.STATUS_CLOSED
                season.is_current = False
                season.end_date = close_end_date
                season.closed_at = timezone.now()
                season.closed_by = actor
                season.save(
                    update_fields=['status', 'is_current', 'end_date', 'closed_at', 'closed_by']
                )

                AccountingSeason.objects.filter(is_current=True).exclude(
                    pk=next_season.pk
                ).update(is_current=False)
                next_season.is_current = True
                next_season.save(update_fields=['is_current'])

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='status_change',
                target_name=f"تقفيل موسم {season.name} → {next_season.name}",
                details=(
                    f"تقفيل الموسم المالي «{season.name}» وفتح/تفعيل الموسم «{next_season.name}» — "
                    f"تم ترحيل أرصدة {carried_count} عميل (صافي مرحّل: {_quantize_money(carried_net_balance):.2f}) "
                    f"وتصفية {settled_count} عميل على 0"
                ),
                changes=[
                    {'field': 'status', 'label': 'حالة الموسم القديم', 'old': 'مفتوح', 'new': 'مُقفل ومؤرشف'},
                    {'field': 'next_season', 'label': 'الموسم الجديد النشط', 'old': season.name, 'new': next_season.name},
                    {'field': 'carried_customers_count', 'label': 'عملاء تم ترحيل أرصدتهم', 'old': '—', 'new': str(carried_count)},
                    {'field': 'settled_customers_count', 'label': 'عملاء تمت تصفيتهم على 0', 'old': '—', 'new': str(settled_count)},
                ],
            )

            stats_map = _build_seasons_stats_map([season.pk, next_season.pk])
            return Response({
                'closed_season': AccountingSeasonSerializer(
                    season, context={'request': request, 'season_stats_map': stats_map}
                ).data,
                'next_season': AccountingSeasonSerializer(
                    next_season, context={'request': request, 'season_stats_map': stats_map}
                ).data,
                'summary': {
                    'carried_customers_count': carried_count,
                    'settled_customers_count': settled_count,
                    'settled_payments_count': settled_payments_count,
                    'carried_debit_total': float(_quantize_money(carried_debit_total)),
                    'carried_credit_total': float(_quantize_money(carried_credit_total)),
                    'carried_net_balance': float(_quantize_money(carried_net_balance)),
                    'settled_net_balance': float(_quantize_money(settled_net_balance)),
                },
            })
        except Exception:
            logger.exception(
                'Unexpected error in AccountingSeasonViewSet.close_season (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise


class CustomerViewSet(BasePermViewSet):
    """
    حسابات العملاء (`/api/accounting/customers/`):
    - `GET`, `POST`, `PATCH` محمية بصلاحية `accounting_customers`.
    - ترجع `invoices_count`, `total_sales`, `total_returns`, `total_payments`, `current_balance`
      للمستندات الفعّالة فقط (باستخدام Subquery لتجنّب الضرب الديكارتي).
    - `GET /api/accounting/customers/<id>/statement/` كشف حساب تفصيلي بالرصيد التراكمي.
    - تسجّل كل عملية في `AuditLog` بقسم `section='accounting'`.
    """

    serializer_class = CustomerSerializer
    permission_classes = [CanAccessAccountingCustomers]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'عميل'
    http_method_names = ['get', 'post', 'patch', 'put', 'head', 'options']

    def get_queryset(self, season=None):
        dec_field = DecimalField(max_digits=14, decimal_places=2)

        if season is None and getattr(self, 'request', None) is not None:
            resolved_season, _err = _resolve_filter_season(self.request)
            season = resolved_season

        inv_filter = {'customer': OuterRef('pk'), 'status': Invoice.STATUS_ACTIVE}
        ret_filter = {'customer': OuterRef('pk'), 'status': SalesReturnInvoice.STATUS_ACTIVE}
        pay_filter = {'customer': OuterRef('pk'), 'status': CustomerPayment.STATUS_ACTIVE}
        adj_filter = {'customer': OuterRef('pk'), 'status': CustomerAdjustment.STATUS_ACTIVE}
        if season is not None:
            inv_filter['season'] = season
            ret_filter['season'] = season
            pay_filter['season'] = season
            adj_filter['season'] = season

        opening_balance_sq = (
            CustomerSeasonOpeningBalance.objects.filter(
                customer=OuterRef('pk'), season=season
            )
            .values('opening_balance')[:1]
            if season is not None
            else CustomerSeasonOpeningBalance.objects.none().values('opening_balance')[:1]
        )

        active_invoices_count_sq = (
            Invoice.objects.filter(**inv_filter)
            .values('customer')
            .annotate(c=Count('id'))
            .values('c')[:1]
        )
        active_sales_sq = (
            Invoice.objects.filter(**inv_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_returns_sq = (
            SalesReturnInvoice.objects.filter(**ret_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_payments_sq = (
            CustomerPayment.objects.filter(**pay_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )
        active_adjustments_sq = (
            CustomerAdjustment.objects.filter(**adj_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )

        return (
            Customer.objects.select_related('created_by')
            .annotate(
                opening_balance_ann=Coalesce(
                    Subquery(opening_balance_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                invoices_count_ann=Coalesce(Subquery(active_invoices_count_sq), Value(0)),
                total_sales_ann=Coalesce(
                    Subquery(active_sales_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_returns_ann=Coalesce(
                    Subquery(active_returns_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_payments_ann=Coalesce(
                    Subquery(active_payments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_adjustments_ann=Coalesce(
                    Subquery(active_adjustments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
            )
            .annotate(
                total_invoiced_amount_ann=F('total_sales_ann'),
                current_balance_ann=ExpressionWrapper(
                    F('opening_balance_ann')
                    + F('total_sales_ann')
                    - F('total_returns_ann')
                    - F('total_payments_ann')
                    - F('total_adjustments_ann'),
                    output_field=dec_field,
                ),
            )
        )

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        qs = self.get_queryset(season=season)

        search = (request.query_params.get('search') or '').strip()
        if search:
            latin_search = _to_latin_digits(search)
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(phone__icontains=latin_search)
                | Q(address__icontains=search)
            )

        discount_filter = (request.query_params.get('discount_filter') or '').strip().lower()
        if discount_filter == 'with_discount':
            qs = qs.filter(discount_percentage__gt=Decimal('0.00'))
        elif discount_filter == 'no_discount':
            qs = qs.filter(discount_percentage=Decimal('0.00'))

        active_filter = (request.query_params.get('is_active') or '').strip().lower()
        if active_filter in ('true', '1'):
            qs = qs.filter(is_active=True)
        elif active_filter in ('false', '0'):
            qs = qs.filter(is_active=False)

        sort = (request.query_params.get('sort') or 'total_desc').strip().lower()
        sort_map = {
            'total_desc': ('-total_invoiced_amount_ann', '-created_at', '-id'),
            'total_asc': ('total_invoiced_amount_ann', '-created_at', '-id'),
            'balance_desc': ('-current_balance_ann', '-total_sales_ann', '-id'),
            'balance_asc': ('current_balance_ann', '-total_sales_ann', '-id'),
            'discount_desc': ('-discount_percentage', '-total_invoiced_amount_ann', '-id'),
            'discount_asc': ('discount_percentage', '-total_invoiced_amount_ann', '-id'),
            'newest': ('-created_at', '-id'),
            'oldest': ('created_at', 'id'),
            'name_asc': ('name', '-id'),
            'name_desc': ('-name', '-id'),
        }
        qs = qs.order_by(*sort_map.get(sort, sort_map['total_desc']))

        serializer = CustomerSerializer(
            qs, many=True, context={'request': request, 'season': season}
        )
        return Response(serializer.data)

    def retrieve(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)
        obj = self.get_object()
        return Response(
            CustomerSerializer(obj, context={'request': request, 'season': season}).data
        )

    @action(detail=True, methods=['get'], url_path='statement')
    def statement(self, request, pk=None):
        """
        كشف حساب العميل (`GET /api/accounting/customers/<id>/statement/?season_id=<id>`):
        يجمع رصيد أول المدة للموسم المختار + فواتير البيع الفعّالة (مدين +)
        وفواتير المرتجع الفعّالة (دائن -) والدفعات الفعّالة (دائن - / رد رصيد +)
        مرتبة زمنياً مع حساب الرصيد التراكمي (running_balance) بدقة Decimal.
        """
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        customer = self.get_object()

        opening_bal_obj = None
        opening_balance = Decimal('0.00')
        if season is not None:
            opening_bal_obj = (
                CustomerSeasonOpeningBalance.objects.select_related('carried_from_season')
                .filter(season=season, customer=customer)
                .first()
            )
            if opening_bal_obj is not None:
                opening_balance = _quantize_money(
                    Decimal(str(opening_bal_obj.opening_balance or '0.00'))
                )

        inv_qs = Invoice.objects.filter(customer=customer, status=Invoice.STATUS_ACTIVE)
        ret_qs = SalesReturnInvoice.objects.filter(
            customer=customer, status=SalesReturnInvoice.STATUS_ACTIVE
        )
        pay_qs = CustomerPayment.objects.filter(customer=customer)
        adj_qs = CustomerAdjustment.objects.filter(customer=customer)
        if season is not None:
            inv_qs = inv_qs.filter(season=season)
            ret_qs = ret_qs.filter(season=season)
            pay_qs = pay_qs.filter(season=season)
            adj_qs = adj_qs.filter(season=season)

        active_invoices = list(
            inv_qs.select_related('factory', 'created_by', 'season').order_by(
                'invoice_date', 'created_at', 'id'
            )
        )
        active_returns = list(
            ret_qs.select_related('factory', 'created_by', 'season').order_by(
                'return_date', 'created_at', 'id'
            )
        )
        all_payments = list(
            pay_qs.select_related('created_by', 'cancelled_by', 'season').order_by(
                '-payment_number', '-id'
            )
        )
        active_payments = [
            p for p in all_payments if p.status == CustomerPayment.STATUS_ACTIVE
        ]
        all_adjustments = list(
            adj_qs.select_related('season', 'customer', 'created_by', 'cancelled_by')
            .prefetch_related('related_invoices')
            .order_by('-adjustment_number', '-id')
        )
        active_adjustments = [
            a for a in all_adjustments if a.status == CustomerAdjustment.STATUS_ACTIVE
        ]

        raw_events = []

        for inv in active_invoices:
            debit = _quantize_money(Decimal(str(inv.total_amount or '0.00')))
            parts = [f"{int(inv.total_items_count or 0)} أصناف / {int(inv.total_pieces_count or 0)} قطعة"]
            if inv.discount_percentage and Decimal(str(inv.discount_percentage)) > Decimal('0'):
                parts.append(f"خصم {float(inv.discount_percentage):g}%")
            if inv.notes:
                parts.append(inv.notes)
            raw_events.append({
                '_sort_key': (inv.invoice_date, inv.created_at, 0, inv.pk),
                '_debit_dec': debit,
                '_credit_dec': Decimal('0.00'),
                '_payment_signed_dec': Decimal('0.00'),
                'id': get_ext_id(inv),
                'entry_type': 'invoice',
                'entry_type_label': 'فاتورة مبيعات',
                'document_number': int(inv.invoice_number),
                'document_label': f'#{inv.invoice_number}',
                'date': inv.invoice_date.isoformat() if inv.invoice_date else '',
                'created_at': inv.created_at.isoformat() if inv.created_at else '',
                'description': ' — '.join(parts),
                'payment_method': '',
                'payment_method_label': '',
                'reference_number': '',
                'cheque_due_date': '',
                'notes': inv.notes or '',
                'debit': float(debit),
                'credit': 0.0,
            })

        for ret in active_returns:
            credit = _quantize_money(Decimal(str(ret.total_amount or '0.00')))
            parts = [f"{int(ret.total_items_count or 0)} أصناف / {int(ret.total_pieces_count or 0)} قطعة"]
            if ret.reason:
                parts.append(ret.reason)
            elif ret.notes:
                parts.append(ret.notes)
            raw_events.append({
                '_sort_key': (ret.return_date, ret.created_at, 1, ret.pk),
                '_debit_dec': Decimal('0.00'),
                '_credit_dec': credit,
                '_payment_signed_dec': Decimal('0.00'),
                'id': get_ext_id(ret),
                'entry_type': 'sales_return',
                'entry_type_label': 'فاتورة مرتجع مبيعات',
                'document_number': int(ret.return_number),
                'document_label': f'#{ret.return_number}',
                'date': ret.return_date.isoformat() if ret.return_date else '',
                'created_at': ret.created_at.isoformat() if ret.created_at else '',
                'description': ' — '.join(parts),
                'payment_method': '',
                'payment_method_label': '',
                'reference_number': '',
                'cheque_due_date': '',
                'notes': ret.notes or ret.reason or '',
                'debit': 0.0,
                'credit': float(credit),
            })

        for pay in active_payments:
            signed_amt = _quantize_money(Decimal(str(pay.amount or '0.00')))
            method_label = pay.get_payment_method_display()
            parts = [method_label]
            if pay.reference_number:
                parts.append(f"مرجع: {pay.reference_number}")
            if pay.payment_method == CustomerPayment.METHOD_CHEQUE and pay.cheque_due_date:
                parts.append(f"استحقاق: {pay.cheque_due_date.isoformat()}")
            if pay.notes:
                parts.append(pay.notes)
            if signed_amt >= Decimal('0.00'):
                debit_dec = Decimal('0.00')
                credit_dec = signed_amt
                entry_label = 'دفعة / تحصيل'
            else:
                debit_dec = abs(signed_amt)
                credit_dec = Decimal('0.00')
                entry_label = 'رد رصيد / تصفية'
            raw_events.append({
                '_sort_key': (pay.payment_date, pay.created_at, 2, pay.pk),
                '_debit_dec': debit_dec,
                '_credit_dec': credit_dec,
                '_payment_signed_dec': signed_amt,
                'id': get_ext_id(pay),
                'entry_type': 'payment',
                'entry_type_label': entry_label,
                'document_number': int(pay.payment_number),
                'document_label': f'#{pay.payment_number}',
                'date': pay.payment_date.isoformat() if pay.payment_date else '',
                'created_at': pay.created_at.isoformat() if pay.created_at else '',
                'description': ' — '.join(parts),
                'payment_method': pay.payment_method,
                'payment_method_label': method_label,
                'reference_number': pay.reference_number or '',
                'cheque_due_date': pay.cheque_due_date.isoformat() if pay.cheque_due_date else '',
                'notes': pay.notes or '',
                'debit': float(debit_dec),
                'credit': float(credit_dec),
            })

        for adj in active_adjustments:
            credit_dec = _quantize_money(Decimal(str(adj.amount or '0.00')))
            type_label = adj.get_adjustment_type_display()
            rel_inv_nums = sorted(int(inv.invoice_number) for inv in adj.related_invoices.all())
            items_list = adj.items_breakdown if isinstance(adj.items_breakdown, list) else []

            parts = []
            if (
                adj.old_discount_percentage is not None
                and adj.new_discount_percentage is not None
            ):
                parts.append(
                    f"تعديل الخصم من {float(adj.old_discount_percentage):g}% إلى {float(adj.new_discount_percentage):g}%"
                )
            elif adj.new_discount_percentage is not None:
                parts.append(f"نسبة خصم {float(adj.new_discount_percentage):g}%")
            if rel_inv_nums:
                inv_str = ', '.join(f"#{n}" for n in rel_inv_nums[:6])
                if len(rel_inv_nums) > 6:
                    inv_str += f" (+{len(rel_inv_nums) - 6})"
                parts.append(f"فواتير: {inv_str}")
            if items_list:
                model_snippets = []
                for it in items_list[:4]:
                    if isinstance(it, dict):
                        mcode = str(it.get('model_code') or '').strip()
                        mqty = int(it.get('quantity_pieces') or 0)
                        if mcode:
                            model_snippets.append(f"{mcode} ({mqty} قطعة)" if mqty else mcode)
                if model_snippets:
                    m_text = '، '.join(model_snippets)
                    if len(items_list) > 4:
                        m_text += f" (+{len(items_list) - 4} موديل)"
                    parts.append(f"موديلات: {m_text}")
            if adj.notes:
                parts.append(adj.notes)
            if not parts:
                parts.append(type_label)

            raw_events.append({
                '_sort_key': (adj.adjustment_date, adj.created_at, 3, adj.pk),
                '_debit_dec': Decimal('0.00'),
                '_credit_dec': credit_dec,
                '_payment_signed_dec': Decimal('0.00'),
                'id': get_ext_id(adj),
                'entry_type': 'adjustment',
                'entry_type_label': type_label,
                'adjustment_type': adj.adjustment_type,
                'document_number': int(adj.adjustment_number),
                'document_label': f'#{adj.adjustment_number}',
                'date': adj.adjustment_date.isoformat() if adj.adjustment_date else '',
                'created_at': adj.created_at.isoformat() if adj.created_at else '',
                'description': ' — '.join(parts),
                'payment_method': '',
                'payment_method_label': '',
                'reference_number': '',
                'cheque_due_date': '',
                'related_invoice_numbers': rel_inv_nums,
                'items_breakdown': items_list,
                'notes': adj.notes or '',
                'debit': 0.0,
                'credit': float(credit_dec),
            })

        raw_events.sort(key=lambda ev: ev['_sort_key'])

        running_balance = opening_balance
        total_sales = Decimal('0.00')
        total_returns = Decimal('0.00')
        total_payments = Decimal('0.00')
        total_adjustments = Decimal('0.00')
        entries = []

        for ev in raw_events:
            debit_dec = ev.pop('_debit_dec')
            credit_dec = ev.pop('_credit_dec')
            pay_signed_dec = ev.pop('_payment_signed_dec')
            ev.pop('_sort_key')

            if ev['entry_type'] == 'invoice':
                total_sales += debit_dec
            elif ev['entry_type'] == 'sales_return':
                total_returns += credit_dec
            elif ev['entry_type'] == 'payment':
                total_payments += pay_signed_dec
            elif ev['entry_type'] == 'adjustment':
                total_adjustments += credit_dec

            running_balance = _quantize_money(running_balance + debit_dec - credit_dec)
            ev['running_balance'] = float(running_balance)
            entries.append(ev)

        total_sales = _quantize_money(total_sales)
        total_returns = _quantize_money(total_returns)
        total_payments = _quantize_money(total_payments)
        total_adjustments = _quantize_money(total_adjustments)
        current_balance = _quantize_money(
            opening_balance + total_sales - total_returns - total_payments - total_adjustments
        )

        opening_balance_detail = None
        if opening_balance != Decimal('0.00'):
            carried_from = getattr(opening_bal_obj, 'carried_from_season', None)
            opening_balance_detail = {
                'amount': float(opening_balance),
                'debit': float(opening_balance) if opening_balance > Decimal('0.00') else 0.0,
                'credit': float(abs(opening_balance)) if opening_balance < Decimal('0.00') else 0.0,
                'balance_status': 'debit' if opening_balance > Decimal('0.00') else 'credit',
                'balance_status_label': (
                    'مدين (عليه لنا)' if opening_balance > Decimal('0.00') else 'دائن (ليه عندنا)'
                ),
                'carried_from_season_id': get_ext_id(carried_from) if carried_from else None,
                'carried_from_season_name': carried_from.name if carried_from else '',
                'date': season.start_date.isoformat() if season and season.start_date else '',
                'notes': (opening_bal_obj.notes if opening_bal_obj else '') or '',
            }

        season_payload = None
        if season is not None:
            season_payload = {
                'id': get_ext_id(season),
                'db_id': season.pk,
                'name': season.name,
                'status': season.status,
                'status_label': season.get_status_display(),
                'is_current': bool(season.is_current),
                'start_date': season.start_date.isoformat() if season.start_date else '',
                'end_date': season.end_date.isoformat() if season.end_date else '',
            }

        customer_data = CustomerSerializer(
            customer, context={'request': request, 'season': season}
        ).data
        payments_data = CustomerPaymentSerializer(
            all_payments, many=True, context={'request': request}
        ).data
        adjustments_data = CustomerAdjustmentSerializer(
            all_adjustments, many=True, context={'request': request}
        ).data

        return Response({
            'season': season_payload,
            'opening_balance_detail': opening_balance_detail,
            'customer': customer_data,
            'summary': {
                'opening_balance': float(opening_balance),
                'total_sales': float(total_sales),
                'total_returns': float(total_returns),
                'total_payments': float(total_payments),
                'total_adjustments': float(total_adjustments),
                'current_balance': float(current_balance),
                'active_invoices_count': len(active_invoices),
                'active_returns_count': len(active_returns),
                'active_payments_count': len(active_payments),
                'active_adjustments_count': len(active_adjustments),
            },
            'entries': entries,
            'payments': payments_data,
            'adjustments': adjustments_data,
        })

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = _safe_actor_user(request)

            name = str(data.get('name') or '').strip()
            if not name:
                return Response(
                    {'detail': 'اسم العميل إجباري ولا يمكن تركه فارغاً.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            discount_pct, err = _parse_discount_percentage(
                data.get('discount_percentage'), required=True
            )
            if err:
                return Response({'detail': err}, status=status.HTTP_400_BAD_REQUEST)

            phone = _to_latin_digits(data.get('phone') or '').strip()[:50]
            address = str(data.get('address') or '').strip()
            is_active = parse_bool_flag(data.get('is_active'), default=True)

            customer = Customer.objects.create(
                name=name[:255],
                discount_percentage=discount_pct,
                phone=phone,
                address=address,
                is_active=is_active,
                created_by=actor,
            )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=customer.name,
                details=(
                    f"إنشاء حساب عميل جديد: {customer.name} "
                    f"(نسبة الخصم: {float(customer.discount_percentage):g}%)"
                ),
                changes=[
                    {'field': 'name', 'label': 'اسم العميل', 'old': '—', 'new': customer.name},
                    {
                        'field': 'discount_percentage',
                        'label': 'نسبة الخصم %',
                        'old': '—',
                        'new': f'{float(customer.discount_percentage):g}%',
                    },
                    {'field': 'phone', 'label': 'رقم الهاتف', 'old': '—', 'new': customer.phone or '—'},
                    {'field': 'address', 'label': 'العنوان', 'old': '—', 'new': customer.address or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=customer.pk)
            return Response(
                CustomerSerializer(fresh, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    def update(self, request, *args, **kwargs):
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            changes = []

            if 'name' in data:
                new_name = str(data.get('name') or '').strip()
                if not new_name:
                    return Response(
                        {'detail': 'اسم العميل إجباري ولا يمكن تركه فارغاً.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_name[:255] != obj.name:
                    changes.append({
                        'field': 'name',
                        'label': 'اسم العميل',
                        'old': obj.name,
                        'new': new_name[:255],
                    })
                    obj.name = new_name[:255]

            if 'discount_percentage' in data:
                new_disc, err = _parse_discount_percentage(
                    data.get('discount_percentage'), required=True
                )
                if err:
                    return Response({'detail': err}, status=status.HTTP_400_BAD_REQUEST)
                if new_disc != obj.discount_percentage:
                    changes.append({
                        'field': 'discount_percentage',
                        'label': 'نسبة الخصم %',
                        'old': f'{float(obj.discount_percentage):g}%',
                        'new': f'{float(new_disc):g}%',
                    })
                    obj.discount_percentage = new_disc

            if 'phone' in data:
                new_phone = _to_latin_digits(data.get('phone') or '').strip()[:50]
                if new_phone != (obj.phone or ''):
                    changes.append({
                        'field': 'phone',
                        'label': 'رقم الهاتف',
                        'old': obj.phone or '—',
                        'new': new_phone or '—',
                    })
                    obj.phone = new_phone

            if 'address' in data:
                new_addr = str(data.get('address') or '').strip()
                if new_addr != (obj.address or ''):
                    changes.append({
                        'field': 'address',
                        'label': 'العنوان',
                        'old': obj.address or '—',
                        'new': new_addr or '—',
                    })
                    obj.address = new_addr

            if 'is_active' in data:
                new_active = parse_bool_flag(data.get('is_active'), default=bool(obj.is_active))
                if new_active != bool(obj.is_active):
                    changes.append({
                        'field': 'is_active',
                        'label': 'الحالة',
                        'old': 'نشط' if obj.is_active else 'موقوف',
                        'new': 'نشط' if new_active else 'موقوف',
                    })
                    obj.is_active = new_active

            obj.save()

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='update',
                target_name=obj.name,
                details=(
                    f"تعديل بيانات العميل: {obj.name} "
                    f"(نسبة الخصم: {float(obj.discount_percentage):g}%)"
                ),
                changes=changes,
            )

            fresh = self.get_queryset().get(pk=obj.pk)
            return Response(CustomerSerializer(fresh, context={'request': request}).data)
        except Exception:
            logger.exception(
                'Unexpected error in CustomerViewSet.update (kwargs=%r, payload=%r)',
                kwargs,
                getattr(request, 'data', None),
            )
            raise

    def partial_update(self, request, *args, **kwargs):
        return self.update(request, *args, **kwargs)


class InvoiceViewSet(BasePermViewSet):
    """
    فواتير قسم الحسابات (`/api/accounting/invoices/`):
    - `GET /api/accounting/invoices/`
    - `GET /api/accounting/invoices/next-number/`
    - `GET /api/accounting/invoices/lookup-model/?code=<model_code>`
    - `GET /api/accounting/invoices/customers/` (خيارات العملاء المنسدلة لمن يملك صلاحية الفواتير)
    - `POST /api/accounting/invoices/` (إنشاء فاتورة بترقيم تسلسلي من 1001 + خصم ذري من FinishedGoodsStock)
    - `POST /api/accounting/invoices/<id>/cancel/` (بصلاحية `accounting_cancel_invoice` — إرجاع المخزون التام)
    """

    queryset = Invoice.objects.select_related(
        'customer', 'season', 'factory', 'created_by', 'cancelled_by'
    ).prefetch_related('items', 'items__model_item')
    serializer_class = InvoiceSerializer
    permission_classes = [CanAccessAccountingInvoices]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'فاتورة'
    http_method_names = ['get', 'post', 'head', 'options']

    def get_permissions(self):
        if getattr(self, 'action', None) == 'cancel':
            return [CanCancelAccountingInvoice()]
        return [CanAccessAccountingInvoices()]

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        qs = self.get_queryset()
        if season is not None:
            qs = qs.filter(season=season)
        params = request.query_params

        status_filter = (params.get('status') or '').strip().lower()
        if status_filter in (Invoice.STATUS_ACTIVE, Invoice.STATUS_CANCELLED):
            qs = qs.filter(status=status_filter)

        customer_filter = (params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(customer=cust_obj)
            else:
                qs = qs.filter(customer__name__icontains=customer_filter)

        date_from = parse_date((params.get('date_from') or '').strip())
        if date_from:
            qs = qs.filter(invoice_date__gte=date_from)
        date_to = parse_date((params.get('date_to') or '').strip())
        if date_to:
            qs = qs.filter(invoice_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(customer__name__icontains=search)
                | Q(items__model_code__icontains=latin_q)
                | Q(notes__icontains=search)
            )
            if latin_q.isdigit():
                q_filter |= Q(invoice_number=int(latin_q))
            qs = qs.filter(q_filter).distinct()

        sort = (params.get('sort') or 'number_desc').strip().lower()
        sort_map = {
            'number_desc': ('-invoice_number', '-id'),
            'number_asc': ('invoice_number', 'id'),
            'newest': ('-created_at', '-invoice_number'),
            'oldest': ('created_at', 'invoice_number'),
            'amount_desc': ('-total_amount', '-invoice_number'),
            'amount_asc': ('total_amount', '-invoice_number'),
            'date_desc': ('-invoice_date', '-invoice_number'),
            'date_asc': ('invoice_date', 'invoice_number'),
        }
        qs = qs.order_by(*sort_map.get(sort, sort_map['number_desc']))

        serializer = InvoiceSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='next-number')
    def next_number(self, request):
        """رقم الفاتورة التسلسلي القادم للمعاينة (يبدأ من 1001)."""
        return Response({'next_invoice_number': _compute_next_invoice_number()})

    @action(detail=False, methods=['get'], url_path='customers')
    def customers_options(self, request):
        """قائمة العملاء المبسطة لاختيار العميل داخل نافذة إنشاء الفاتورة."""
        rows = Customer.objects.filter(is_active=True).order_by('name', 'id')
        return Response([
            {
                'id': get_ext_id(c),
                'db_id': c.pk,
                'name': c.name,
                'discount_percentage': float(c.discount_percentage or Decimal('0.00')),
                'phone': c.phone or '',
                'address': c.address or '',
            }
            for c in rows
        ])

    @action(detail=False, methods=['get'], url_path='lookup-model')
    def lookup_model(self, request):
        """
        بحث فوري بكود الموديل داخل مخزن الإنتاج التام (`FinishedGoodsStock`)
        لإدخال الأصناف بالكيبورد السريع في الفاتورة.
        """
        raw_code = (request.query_params.get('code') or '').strip()
        code = _to_latin_digits(raw_code).strip()
        if not code:
            return Response(
                {'detail': 'يرجى إدخال كود الموديل للبحث.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        stock = (
            FinishedGoodsStock.objects.select_related('model', 'model__factory')
            .filter(model__is_deleted=False, model__model_code__iexact=code)
            .first()
        )
        if stock is None:
            return Response(
                {'detail': f'الموديل ({code}) غير موجود في مخزن الإنتاج التام.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        model = stock.model
        factory_obj = getattr(model, 'factory', None)
        available = int(stock.available_pieces)
        unit_price = Decimal(str(stock.unit_price or Decimal('0.00')))
        warning = ''
        if available <= 0:
            warning = f'الموديل ({model.model_code}) رصيده المتاح حالياً 0 قطعة في مخزن الإنتاج التام.'
        elif unit_price <= Decimal('0.00'):
            warning = f'سعر القطعة للموديل ({model.model_code}) يساوي 0 في مخزن الإنتاج التام — يرجى تسجيل السعر أولاً.'

        return Response({
            'stock_id': get_ext_id(stock),
            'model_id': get_ext_id(model),
            'model_db_id': model.pk,
            'model_code': model.model_code,
            'description': stock.description or default_model_description(model),
            'unit_price': float(unit_price),
            'available_pieces': available,
            'total_received_pieces': int(stock.total_received_pieces or 0),
            'total_sold_pieces': int(stock.total_sold_pieces or 0),
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'factory_logo_url': (factory_obj.logo_url or '') if factory_obj else '',
            'factory_subtitle': (getattr(factory_obj, 'subtitle', '') or '') if factory_obj else '',
            'factory_phone': (getattr(factory_obj, 'phone', '') or '') if factory_obj else '',
            'factory_address': (getattr(factory_obj, 'address', '') or '') if factory_obj else '',
            'factory_invoice_note': (getattr(factory_obj, 'invoice_note', '') or '') if factory_obj else '',
            'farsha_number': stock.farsha_number or '',
            'is_available': available > 0,
            'has_valid_price': unit_price > Decimal('0.00'),
            'warning': warning,
        })

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = _safe_actor_user(request)

            customer_key = data.get('customer_id') or data.get('customer')
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار عميل صالح لإنشاء الفاتورة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_date = (data.get('invoice_date') or '').strip() if data.get('invoice_date') else ''
            if raw_date:
                invoice_date = parse_date(_to_latin_digits(raw_date))
                if invoice_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الفاتورة غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                invoice_date = date.today()

            raw_items = data.get('items')
            if not isinstance(raw_items, list) or len(raw_items) == 0:
                return Response(
                    {'detail': 'يجب إضافة صنف واحد على الأقل داخل الفاتورة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            factory_override = None
            if data.get('factory_id') or data.get('factory'):
                factory_override = resolve_by_id(
                    FactoryBrand, data.get('factory_id') or data.get('factory')
                )

            notes = str(data.get('notes') or '').strip()

            # التحقق المبدئي من الأصناف وحل معرفات الموديلات قبل القفل الذري.
            parsed_rows = []
            model_pks = set()
            for idx, raw_item in enumerate(raw_items, start=1):
                if not isinstance(raw_item, dict):
                    return Response(
                        {'detail': f'بيانات الصنف رقم {idx} غير صالحة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                model_obj = None
                m_key = raw_item.get('model_id') or raw_item.get('model_item')
                if m_key:
                    model_obj = resolve_by_id(ModelItem, m_key)
                if model_obj is None:
                    m_code = _to_latin_digits(raw_item.get('model_code') or '').strip()
                    if m_code:
                        model_obj = ModelItem.objects.filter(
                            is_deleted=False, model_code__iexact=m_code
                        ).first()
                if model_obj is None or model_obj.is_deleted:
                    bad_code = str(raw_item.get('model_code') or raw_item.get('model_id') or f'#{idx}')
                    return Response(
                        {'detail': f'الموديل ({bad_code}) غير موجود في النظام أو محذوف.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                raw_qty = _to_latin_digits(raw_item.get('quantity_pieces') or raw_item.get('quantity') or '').strip()
                try:
                    qty = int(raw_qty)
                except (ValueError, TypeError):
                    return Response(
                        {'detail': f'الكمية للموديل ({model_obj.model_code}) يجب أن تكون عدداً صحيحاً موجباً.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if qty <= 0:
                    return Response(
                        {'detail': f'الكمية للموديل ({model_obj.model_code}) يجب أن تكون أكبر من صفر.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                parsed_rows.append({
                    'line_number': idx,
                    'model_pk': model_obj.pk,
                    'model_code': model_obj.model_code,
                    'quantity_pieces': qty,
                    'description_override': str(raw_item.get('description') or '').strip(),
                })
                model_pks.add(model_obj.pk)

            with transaction.atomic():
                # قفل الإعدادات والموسم والعميل لضمان التسلسل الذري ومنع الكتابة داخل موسم مقفل
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                Customer.objects.select_for_update(of=('self',)).get(pk=customer.pk)

                # قفل صفوف مخزن الإنتاج التام بترتيب ثابت بدون LEFT OUTER JOIN على factory
                # لتجنّب NotSupportedError (FOR UPDATE على outer join) في PostgreSQL.
                locked_stocks = {
                    s.model_id: s
                    for s in FinishedGoodsStock.objects.select_for_update(of=('self',))
                    .select_related('model')
                    .filter(model_id__in=sorted(model_pks))
                    .order_by('pk')
                }

                # حساب الكمية التراكمية المطلوبة لكل موديل (حتى لو تكرر الموديل في أكثر من سطر)
                cumulative_by_model = {}
                prepared_items = []
                subtotal = Decimal('0.00')
                total_pieces = 0
                inferred_factory = factory_override

                for row in parsed_rows:
                    stock = locked_stocks.get(row['model_pk'])
                    if stock is None:
                        return Response(
                            {'detail': f"الموديل ({row['model_code']}) غير موجود في مخزن الإنتاج التام."},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                    unit_price = _quantize_money(Decimal(str(stock.unit_price or Decimal('0.00'))))
                    if unit_price <= Decimal('0.00'):
                        return Response(
                            {
                                'detail': (
                                    f"سعر القطعة للموديل ({stock.model.model_code}) يساوي 0 "
                                    "في مخزن الإنتاج التام — يرجى تسجيل السعر أولاً."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                    qty = row['quantity_pieces']
                    new_cum = cumulative_by_model.get(stock.model_id, 0) + qty
                    available = int(stock.available_pieces)
                    if new_cum > available:
                        return Response(
                            {
                                'detail': (
                                    f"الكمية المطلوبة للموديل ({stock.model.model_code}) هي ({new_cum}) قطعة، "
                                    f"بينما المتاح في مخزن الإنتاج التام هو ({available}) قطعة فقط."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    cumulative_by_model[stock.model_id] = new_cum

                    if inferred_factory is None and getattr(stock.model, 'factory_id', None):
                        inferred_factory = FactoryBrand.objects.filter(
                            pk=stock.model.factory_id
                        ).first()

                    line_total = _quantize_money(Decimal(qty) * unit_price)
                    subtotal += line_total
                    total_pieces += qty

                    desc = (
                        row['description_override']
                        or stock.description
                        or default_model_description(stock.model)
                    )[:255]

                    prepared_items.append({
                        'line_number': row['line_number'],
                        'model_item': stock.model,
                        'model_code': stock.model.model_code,
                        'description': desc,
                        'quantity_pieces': qty,
                        'unit_price': unit_price,
                        'line_total': line_total,
                    })

                subtotal = _quantize_money(subtotal)
                discount_pct = _quantize_money(
                    Decimal(str(customer.discount_percentage or Decimal('0.00')))
                )
                discount_amount = _quantize_money(
                    subtotal * discount_pct / Decimal('100')
                )
                total_amount = _quantize_money(subtotal - discount_amount)

                # توليد رقم الفاتورة التسلسلي داخل المعاملة الذرية (يبدأ من 1001 بدون تكرار)
                latest_invoice = (
                    Invoice.objects.select_for_update(of=('self',))
                    .order_by('-invoice_number')
                    .first()
                )
                if latest_invoice is None or int(latest_invoice.invoice_number) < INVOICE_START_NUMBER:
                    next_num = INVOICE_START_NUMBER
                else:
                    next_num = int(latest_invoice.invoice_number) + 1

                invoice = Invoice.objects.create(
                    invoice_number=next_num,
                    customer=customer,
                    season=locked_season,
                    factory=inferred_factory,
                    invoice_date=invoice_date,
                    subtotal=subtotal,
                    discount_percentage=discount_pct,
                    discount_amount=discount_amount,
                    total_amount=total_amount,
                    total_items_count=len(prepared_items),
                    total_pieces_count=total_pieces,
                    status=Invoice.STATUS_ACTIVE,
                    notes=notes,
                    created_by=actor,
                )

                InvoiceItem.objects.bulk_create([
                    InvoiceItem(invoice=invoice, **item_data)
                    for item_data in prepared_items
                ])

                # خصم الكميات ذرياً من مخزن الإنتاج التام
                for m_id, total_qty in cumulative_by_model.items():
                    stock = locked_stocks[m_id]
                    stock.total_sold_pieces = int(stock.total_sold_pieces or 0) + int(total_qty)
                    stock.save(update_fields=['total_sold_pieces', 'updated_at'])

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"فاتورة #{invoice.invoice_number} — {customer.name}",
                details=(
                    f"إنشاء فاتورة رقم #{invoice.invoice_number} للعميل {customer.name} "
                    f"({invoice.total_items_count} أصناف / {invoice.total_pieces_count} قطعة) "
                    f"— قبل الخصم: {invoice.subtotal:.2f} | خصم: {float(invoice.discount_percentage):g}% ({invoice.discount_amount:.2f}) "
                    f"| الصافي: {invoice.total_amount:.2f}"
                ),
                changes=[
                    {'field': 'invoice_number', 'label': 'رقم الفاتورة', 'old': '—', 'new': str(invoice.invoice_number)},
                    {'field': 'customer', 'label': 'العميل', 'old': '—', 'new': customer.name},
                    {'field': 'subtotal', 'label': 'إجمالي قبل الخصم', 'old': '—', 'new': f'{invoice.subtotal:.2f}'},
                    {'field': 'discount_percentage', 'label': 'نسبة الخصم %', 'old': '—', 'new': f'{float(invoice.discount_percentage):g}%'},
                    {'field': 'discount_amount', 'label': 'قيمة الخصم', 'old': '—', 'new': f'{invoice.discount_amount:.2f}'},
                    {'field': 'total_amount', 'label': 'الإجمالي الصافي', 'old': '—', 'new': f'{invoice.total_amount:.2f}'},
                ],
            )

            fresh = self.get_queryset().get(pk=invoice.pk)
            return Response(
                InvoiceSerializer(fresh, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in InvoiceViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        """
        إلغاء فاتورة (بصلاحية `accounting_cancel_invoice`):
        - يحفظ الفاتورة بحالة `cancelled` دون حذفها للحفاظ على التسلسل.
        - يُرجع الكميات ذرياً إلى `FinishedGoodsStock` (`total_sold_pieces -= qty`).
        """
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            actor = _safe_actor_user(request)
            cancel_reason = str(
                data.get('cancel_reason') or data.get('reason') or ''
            ).strip()

            with transaction.atomic():
                # تجنّب LEFT OUTER JOIN مع FOR UPDATE على PostgreSQL (لا ننضم لـ factory القابل للـ NULL هنا).
                invoice = (
                    Invoice.objects.select_for_update(of=('self',))
                    .select_related('customer')
                    .prefetch_related('items', 'items__model_item')
                    .get(pk=obj.pk)
                )
                if invoice.status == Invoice.STATUS_CANCELLED:
                    return Response(
                        {'detail': f'الفاتورة رقم #{invoice.invoice_number} ملغاة بالفعل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if invoice.season_id:
                    inv_season = AccountingSeason.objects.select_for_update(of=('self',)).filter(
                        pk=invoice.season_id
                    ).first()
                    if inv_season is not None and inv_season.status == AccountingSeason.STATUS_CLOSED:
                        return Response(
                            {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                Customer.objects.select_for_update(of=('self',)).get(pk=invoice.customer_id)

                has_active_adjustment = CustomerAdjustment.objects.filter(
                    related_invoices=invoice,
                    status=CustomerAdjustment.STATUS_ACTIVE,
                ).exists()
                if has_active_adjustment:
                    return Response(
                        {
                            'detail': (
                                'لا يمكن إلغاء الفاتورة لوجود إشعار خصم فعّال مرتبط بها — '
                                'يرجى إلغاء إشعار الخصم أولاً.'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                qty_by_model = {}
                for item in invoice.items.all():
                    qty_by_model[item.model_item_id] = (
                        qty_by_model.get(item.model_item_id, 0) + int(item.quantity_pieces or 0)
                    )

                if qty_by_model:
                    # التحقق من أن استبعاد هذه الفاتورة لا يترك كميات مرتجعة فعّالة أعلى من الكميات المباعة المتبقية
                    for m_id in sorted(qty_by_model.keys()):
                        remaining_sold_qs = InvoiceItem.objects.filter(
                            invoice__customer_id=invoice.customer_id,
                            invoice__status=Invoice.STATUS_ACTIVE,
                            model_item_id=m_id,
                        ).exclude(invoice_id=invoice.pk)
                        active_returned_qs = SalesReturnItem.objects.filter(
                            sales_return__customer_id=invoice.customer_id,
                            sales_return__status=SalesReturnInvoice.STATUS_ACTIVE,
                            model_item_id=m_id,
                        )
                        if invoice.season_id:
                            remaining_sold_qs = remaining_sold_qs.filter(
                                invoice__season_id=invoice.season_id
                            )
                            active_returned_qs = active_returned_qs.filter(
                                sales_return__season_id=invoice.season_id
                            )
                        remaining_sold = int(
                            remaining_sold_qs.aggregate(total=Sum('quantity_pieces')).get('total')
                            or 0
                        )
                        active_returned = int(
                            active_returned_qs.aggregate(total=Sum('quantity_pieces')).get('total')
                            or 0
                        )
                        if active_returned > remaining_sold:
                            return Response(
                                {
                                    'detail': (
                                        'لا يمكن إلغاء الفاتورة لوجود فواتير مرتجع فعّالة معتمدة على '
                                        'كمياتها — يرجى إلغاء المرتجع أولاً.'
                                    )
                                },
                                status=status.HTTP_400_BAD_REQUEST,
                            )

                if qty_by_model:
                    locked_stocks = {
                        s.model_id: s
                        for s in FinishedGoodsStock.objects.select_for_update(of=('self',))
                        .filter(model_id__in=sorted(qty_by_model.keys()))
                        .order_by('pk')
                    }
                    for m_id, return_qty in qty_by_model.items():
                        stock = locked_stocks.get(m_id)
                        if stock is not None:
                            stock.total_sold_pieces = max(
                                0, int(stock.total_sold_pieces or 0) - int(return_qty)
                            )
                            stock.save(update_fields=['total_sold_pieces', 'updated_at'])

                invoice.status = Invoice.STATUS_CANCELLED
                invoice.cancelled_at = timezone.now()
                invoice.cancelled_by = actor
                invoice.cancel_reason = cancel_reason
                invoice.save(
                    update_fields=['status', 'cancelled_at', 'cancelled_by', 'cancel_reason']
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='status_change',
                target_name=f"فاتورة #{invoice.invoice_number} — {invoice.customer.name}",
                details=(
                    f"إلغاء فاتورة رقم #{invoice.invoice_number} للعميل {invoice.customer.name} "
                    f"بقيمة {invoice.total_amount:.2f} وإرجاع {invoice.total_pieces_count} قطعة إلى مخزن الإنتاج التام"
                    + (f" — السبب: {cancel_reason}" if cancel_reason else '')
                ),
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'فعّالة', 'new': 'ملغاة'},
                    {'field': 'total_amount', 'label': 'الإجمالي الصافي', 'old': f'{invoice.total_amount:.2f}', 'new': 'ملغاة'},
                    {'field': 'cancel_reason', 'label': 'سبب الإلغاء', 'old': '—', 'new': cancel_reason or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=invoice.pk)
            return Response(InvoiceSerializer(fresh, context={'request': request}).data)
        except Exception:
            logger.exception(
                'Unexpected error in InvoiceViewSet.cancel (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise


class _BatchPaymentValidationError(Exception):
    """خطأ تحقق داخلي يرفع داخل transaction.atomic() لضمان التراجع الذري الكامل لكشف التحصيل."""

    def __init__(self, detail: str, row_index=None):
        super().__init__(detail)
        self.detail = detail
        self.row_index = row_index


class CustomerPaymentViewSet(BasePermViewSet):
    """
    دفعات وتحصيلات العملاء وكشوف التحصيل الجماعية (`/api/accounting/payments/`):
    - `GET /api/accounting/payments/`: سجل الدفعات مع فلاتر الموسم والعميل وطريقة الدفع والتاريخ والبحث.
    - `POST /api/accounting/payments/`: تسجيل دفعة فردية بترقيم تسلسلي ذري يبدأ من 5001.
    - `POST /api/accounting/payments/batch/`: ترحيل كشف تحصيل جماعي ذري بالكامل مع ربط الشيكات تلقائياً بمحفظة الشيكات.
    - `GET /api/accounting/payments/batches/`: استعراض كشوف التحصيل الجماعية مع الدفعات وتفصيل الإجماليات.
    - `GET /api/accounting/payments/customers/`: قائمة العملاء مع الرصيد الحالي للموسم المختار للإدخال السريع.
    - `POST /api/accounting/payments/<id>/cancel/` بصلاحية `accounting_cancel_invoice`.
    - كل عملية تُسجّل في `AuditLog` بقسم `section='accounting'`.
    """

    queryset = CustomerPayment.objects.select_related(
        'customer', 'season', 'collection_batch', 'cheque', 'created_by', 'cancelled_by'
    )
    serializer_class = CustomerPaymentSerializer
    permission_classes = [CanAccessAccounting]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'دفعة عميل'
    http_method_names = ['get', 'post', 'head', 'options']

    def get_permissions(self):
        action_name = getattr(self, 'action', None)
        if action_name == 'cancel':
            return [CanCancelAccountingInvoice()]
        if action_name == 'customers_options':
            return [CanAccessAccountingCustomers()]
        return [CanAccessAccounting()]

    @action(detail=False, methods=['get'], url_path='customers')
    def customers_options(self, request):
        """قائمة العملاء النشطين مع الرصيد الحالي للموسم المختار لصفحة الدفعات الجماعية."""
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        dec_field = DecimalField(max_digits=14, decimal_places=2)
        inv_filter = {'customer': OuterRef('pk'), 'status': Invoice.STATUS_ACTIVE}
        ret_filter = {'customer': OuterRef('pk'), 'status': SalesReturnInvoice.STATUS_ACTIVE}
        pay_filter = {'customer': OuterRef('pk'), 'status': CustomerPayment.STATUS_ACTIVE}
        adj_filter = {'customer': OuterRef('pk'), 'status': CustomerAdjustment.STATUS_ACTIVE}
        if season is not None:
            inv_filter['season'] = season
            ret_filter['season'] = season
            pay_filter['season'] = season
            adj_filter['season'] = season

        opening_balance_sq = (
            CustomerSeasonOpeningBalance.objects.filter(
                customer=OuterRef('pk'), season=season
            )
            .values('opening_balance')[:1]
            if season is not None
            else CustomerSeasonOpeningBalance.objects.none().values('opening_balance')[:1]
        )
        active_sales_sq = (
            Invoice.objects.filter(**inv_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_returns_sq = (
            SalesReturnInvoice.objects.filter(**ret_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_payments_sq = (
            CustomerPayment.objects.filter(**pay_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )
        active_adjustments_sq = (
            CustomerAdjustment.objects.filter(**adj_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )

        qs = (
            Customer.objects.filter(is_active=True)
            .annotate(
                opening_balance_ann=Coalesce(
                    Subquery(opening_balance_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_sales_ann=Coalesce(
                    Subquery(active_sales_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_returns_ann=Coalesce(
                    Subquery(active_returns_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_payments_ann=Coalesce(
                    Subquery(active_payments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_adjustments_ann=Coalesce(
                    Subquery(active_adjustments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
            )
            .annotate(
                current_balance_ann=ExpressionWrapper(
                    F('opening_balance_ann')
                    + F('total_sales_ann')
                    - F('total_returns_ann')
                    - F('total_payments_ann')
                    - F('total_adjustments_ann'),
                    output_field=dec_field,
                ),
            )
            .order_by('name', 'id')
        )

        return Response([
            {
                'id': get_ext_id(c),
                'db_id': c.pk,
                'name': c.name,
                'phone': c.phone or '',
                'discount_percentage': float(_quantize_money(Decimal(str(c.discount_percentage or '0.00')))),
                'current_balance': float(_quantize_money(Decimal(str(c.current_balance_ann or '0.00')))),
            }
            for c in qs
        ])

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        qs = self.get_queryset()
        if season is not None:
            qs = qs.filter(season=season)
        params = request.query_params

        customer_filter = (params.get('customer_id') or params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(customer=cust_obj)
            else:
                qs = qs.filter(customer__name__icontains=customer_filter)

        batch_filter = (params.get('batch_id') or params.get('collection_batch_id') or '').strip()
        if batch_filter:
            batch_obj = resolve_by_id(PaymentCollectionBatch, batch_filter)
            if batch_obj is not None:
                qs = qs.filter(collection_batch=batch_obj)
            elif _to_latin_digits(batch_filter).isdigit():
                qs = qs.filter(collection_batch__batch_number=int(_to_latin_digits(batch_filter)))

        status_filter = (params.get('status') or '').strip().lower()
        if status_filter in (CustomerPayment.STATUS_ACTIVE, CustomerPayment.STATUS_CANCELLED):
            qs = qs.filter(status=status_filter)

        method_filter = (params.get('payment_method') or '').strip().lower()
        valid_methods = {m[0] for m in CustomerPayment.METHOD_CHOICES}
        if method_filter in valid_methods:
            qs = qs.filter(payment_method=method_filter)

        date_from = parse_date(_to_latin_digits((params.get('date_from') or '').strip()))
        if date_from:
            qs = qs.filter(payment_date__gte=date_from)
        date_to = parse_date(_to_latin_digits((params.get('date_to') or '').strip()))
        if date_to:
            qs = qs.filter(payment_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(customer__name__icontains=search)
                | Q(reference_number__icontains=latin_q)
                | Q(notes__icontains=search)
                | Q(collection_batch__collector_name__icontains=search)
                | Q(cheque__drawer_name__icontains=search)
                | Q(cheque__cheque_number__icontains=latin_q)
            )
            if latin_q.isdigit():
                num_val = int(latin_q)
                q_filter |= Q(payment_number=num_val) | Q(collection_batch__batch_number=num_val)
            qs = qs.filter(q_filter)

        qs = qs.order_by('-payment_date', '-payment_number', '-id')
        serializer = CustomerPaymentSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='batches')
    def batches(self, request):
        """قائمة كشوف التحصيل الجماعية مع تفاصيل الدفعات وتفصيل الإجماليات حسب طريقة الدفع."""
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        payments_prefetch = Prefetch(
            'payments',
            queryset=CustomerPayment.objects.select_related(
                'customer', 'season', 'collection_batch', 'cheque', 'created_by', 'cancelled_by'
            ).order_by('payment_number', 'id'),
        )
        qs = PaymentCollectionBatch.objects.select_related(
            'season', 'created_by'
        ).prefetch_related(payments_prefetch)

        if season is not None:
            qs = qs.filter(season=season)

        params = request.query_params
        date_from = parse_date(_to_latin_digits((params.get('date_from') or '').strip()))
        if date_from:
            qs = qs.filter(collection_date__gte=date_from)
        date_to = parse_date(_to_latin_digits((params.get('date_to') or '').strip()))
        if date_to:
            qs = qs.filter(collection_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(collector_name__icontains=search)
                | Q(notes__icontains=search)
                | Q(payments__customer__name__icontains=search)
                | Q(payments__reference_number__icontains=latin_q)
            )
            if latin_q.isdigit():
                num_val = int(latin_q)
                q_filter |= Q(batch_number=num_val) | Q(payments__payment_number=num_val)
            qs = qs.filter(q_filter).distinct()

        qs = qs.order_by('-collection_date', '-batch_number', '-id')
        serializer = PaymentCollectionBatchSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['post'], url_path='batch')
    def batch(self, request):
        """
        ترحيل كشف تحصيل جماعي ذري بالكامل (`POST /api/accounting/payments/batch/`):
        - يعمل بالكامل داخل `transaction.atomic()` — أي خطأ في أي سطر يلغي الكشف بالكامل (Rollback).
        - يتحقق من أن الموسم المختار مفتوح ويمنع الترحيل داخل موسم مقفل (400).
        - يربط سطور الدفع بالشيك تلقائياً بمحفظة الشيكات (`CustomerCheque`) عبر `linked_payment`
          بدون أي ازدواجية في خصم العميل.
        """
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            raw_date = str(data.get('collection_date') or '').strip()
            if raw_date:
                collection_date = parse_date(_to_latin_digits(raw_date))
                if collection_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ التحصيل غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                collection_date = date.today()

            collector_name = str(data.get('collector_name') or '').strip()[:150]
            batch_notes = str(data.get('notes') or '').strip()

            entries = data.get('entries')
            if not isinstance(entries, list) or len(entries) == 0:
                return Response(
                    {'detail': 'يرجى إضافة سطر واحد على الأقل لترحيل كشف التحصيل الجماعي.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            valid_methods = {m[0] for m in CustomerPayment.METHOD_CHOICES}

            try:
                with transaction.atomic():
                    # أقفال آمنة 100% على PostgreSQL بدون أي LEFT OUTER JOIN
                    GlobalSettings.objects.select_for_update(of=('self',)).get(
                        pk=GlobalSettings.get_solo().pk
                    )
                    locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                        pk=target_season.pk
                    )
                    if locked_season.status == AccountingSeason.STATUS_CLOSED:
                        raise _BatchPaymentValidationError(CLOSED_SEASON_ERROR_MESSAGE)

                    latest_batch = (
                        PaymentCollectionBatch.objects.select_for_update(of=('self',))
                        .order_by('-batch_number')
                        .first()
                    )
                    if (
                        latest_batch is None
                        or int(latest_batch.batch_number) < PAYMENT_COLLECTION_BATCH_START_NUMBER
                    ):
                        next_batch_num = PAYMENT_COLLECTION_BATCH_START_NUMBER
                    else:
                        next_batch_num = int(latest_batch.batch_number) + 1

                    latest_pay = (
                        CustomerPayment.objects.select_for_update(of=('self',))
                        .order_by('-payment_number')
                        .first()
                    )
                    if (
                        latest_pay is None
                        or int(latest_pay.payment_number) < CUSTOMER_PAYMENT_START_NUMBER
                    ):
                        next_pay_num = CUSTOMER_PAYMENT_START_NUMBER
                    else:
                        next_pay_num = int(latest_pay.payment_number) + 1

                    # جمع وقفل العملاء المعنيين بترتيب تصاعدي ثابت لتفادي أي Deadlock
                    resolved_customers_cache = {}
                    customer_pks_to_lock = set()
                    for idx, raw_entry in enumerate(entries, start=1):
                        if not isinstance(raw_entry, dict):
                            raise _BatchPaymentValidationError(
                                f'السطر رقم {idx}: بيانات السطر غير صالحة.',
                                row_index=idx - 1,
                            )
                        cust_key = raw_entry.get('customer_id') or raw_entry.get('customer')
                        cache_key = str(cust_key or '').strip()
                        if not cache_key:
                            raise _BatchPaymentValidationError(
                                f'السطر رقم {idx}: يرجى اختيار العميل.',
                                row_index=idx - 1,
                            )
                        if cache_key not in resolved_customers_cache:
                            cust_obj = resolve_by_id(Customer, cust_key)
                            if cust_obj is None:
                                raise _BatchPaymentValidationError(
                                    f'السطر رقم {idx}: العميل المحدد غير موجود.',
                                    row_index=idx - 1,
                                )
                            resolved_customers_cache[cache_key] = cust_obj
                            customer_pks_to_lock.add(cust_obj.pk)

                    if customer_pks_to_lock:
                        list(
                            Customer.objects.select_for_update(of=('self',))
                            .filter(pk__in=sorted(customer_pks_to_lock))
                            .order_by('pk')
                        )

                    batch_obj = PaymentCollectionBatch.objects.create(
                        batch_number=next_batch_num,
                        season=locked_season,
                        collection_date=collection_date,
                        collector_name=collector_name,
                        notes=batch_notes,
                        total_amount=Decimal('0.00'),
                        total_count=0,
                        created_by=actor,
                    )

                    total_amount = Decimal('0.00')
                    cheques_created_count = 0
                    method_totals = {
                        CustomerPayment.METHOD_CASH: Decimal('0.00'),
                        CustomerPayment.METHOD_BANK_TRANSFER: Decimal('0.00'),
                        CustomerPayment.METHOD_CHEQUE: Decimal('0.00'),
                        CustomerPayment.METHOD_OTHER: Decimal('0.00'),
                    }

                    for idx, entry in enumerate(entries, start=1):
                        cust_key = str(entry.get('customer_id') or entry.get('customer') or '').strip()
                        customer = resolved_customers_cache[cust_key]

                        amount, amt_err = _parse_positive_money(
                            entry.get('amount'),
                            f'السطر رقم {idx} ({customer.name}): المبلغ',
                        )
                        if amt_err:
                            raise _BatchPaymentValidationError(amt_err, row_index=idx - 1)

                        payment_method = str(
                            entry.get('payment_method') or CustomerPayment.METHOD_CASH
                        ).strip().lower()
                        if payment_method not in valid_methods:
                            raise _BatchPaymentValidationError(
                                f'السطر رقم {idx} ({customer.name}): طريقة الدفع غير صالحة.',
                                row_index=idx - 1,
                            )

                        reference_number = _to_latin_digits(
                            entry.get('reference_number') or ''
                        ).strip()[:100]
                        row_notes = str(entry.get('notes') or '').strip()

                        cheque_due_date = None
                        should_create_cheque = False
                        drawer_name = ''
                        cheque_number = ''
                        bank_name = ''

                        if payment_method == CustomerPayment.METHOD_CHEQUE:
                            drawer_name = str(entry.get('drawer_name') or '').strip()
                            cheque_number = _to_latin_digits(
                                entry.get('cheque_number') or reference_number or ''
                            ).strip()[:100]
                            bank_name = str(entry.get('bank_name') or '').strip()[:150]
                            raw_due = str(
                                entry.get('due_date') or entry.get('cheque_due_date') or ''
                            ).strip()
                            if raw_due:
                                cheque_due_date = parse_date(_to_latin_digits(raw_due))
                                if cheque_due_date is None:
                                    raise _BatchPaymentValidationError(
                                        f'السطر رقم {idx} ({customer.name}): صيغة تاريخ استحقاق الشيك غير صالحة (YYYY-MM-DD).',
                                        row_index=idx - 1,
                                    )

                            if not drawer_name:
                                raise _BatchPaymentValidationError(
                                    f'السطر رقم {idx} ({customer.name}): اسم صاحب الشيك (الساحب) مطلوب لربط الشيك بالمحفظة.',
                                    row_index=idx - 1,
                                )
                            if not cheque_number:
                                raise _BatchPaymentValidationError(
                                    f'السطر رقم {idx} ({customer.name}): رقم الشيك مطلوب لربط الشيك بالمحفظة.',
                                    row_index=idx - 1,
                                )
                            if cheque_due_date is None:
                                raise _BatchPaymentValidationError(
                                    f'السطر رقم {idx} ({customer.name}): تاريخ استحقاق الشيك مطلوب لربط الشيك بالمحفظة.',
                                    row_index=idx - 1,
                                )
                            should_create_cheque = True
                            reference_number = cheque_number

                        payment_notes = row_notes
                        if should_create_cheque:
                            cheque_summary = f"شيك رقم {cheque_number} — الساحب: {drawer_name}"
                            if bank_name:
                                cheque_summary += f" — بنك: {bank_name}"
                            if row_notes:
                                payment_notes = f"{cheque_summary} — {row_notes}"
                            else:
                                payment_notes = cheque_summary

                        payment = CustomerPayment.objects.create(
                            payment_number=next_pay_num,
                            customer=customer,
                            season=locked_season,
                            collection_batch=batch_obj,
                            payment_date=collection_date,
                            amount=amount,
                            payment_method=payment_method,
                            reference_number=reference_number,
                            cheque_due_date=cheque_due_date,
                            notes=payment_notes,
                            status=CustomerPayment.STATUS_ACTIVE,
                            created_by=actor,
                        )
                        next_pay_num += 1

                        if should_create_cheque:
                            CustomerCheque.objects.create(
                                season=locked_season,
                                drawer_name=drawer_name[:255],
                                cheque_number=cheque_number,
                                bank_name=bank_name,
                                amount=amount,
                                received_date=collection_date,
                                due_date=cheque_due_date,
                                received_from_customer=customer,
                                linked_payment=payment,
                                status=CustomerCheque.STATUS_IN_PORTFOLIO,
                                notes=row_notes,
                                created_by=actor,
                            )
                            cheques_created_count += 1

                        total_amount += amount
                        method_totals[payment_method] += amount

                    batch_obj.total_amount = _quantize_money(total_amount)
                    batch_obj.total_count = len(entries)
                    batch_obj.save(update_fields=['total_amount', 'total_count'])
            except _BatchPaymentValidationError as exc:
                payload = {'detail': exc.detail}
                if exc.row_index is not None:
                    payload['row_index'] = exc.row_index
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"كشف تحصيل #{batch_obj.batch_number}",
                details=(
                    f"ترحيل كشف تحصيل جماعي رقم #{batch_obj.batch_number} "
                    f"({batch_obj.total_count} دفعة) بإجمالي {batch_obj.total_amount:.2f}"
                    + (f" — المحصّل: {collector_name}" if collector_name else '')
                    + (f" — تم ربط {cheques_created_count} شيك بمحفظة الشيكات" if cheques_created_count else '')
                ),
                changes=[
                    {'field': 'batch_number', 'label': 'رقم الكشف', 'old': '—', 'new': str(batch_obj.batch_number)},
                    {'field': 'collection_date', 'label': 'تاريخ التحصيل', 'old': '—', 'new': collection_date.isoformat()},
                    {'field': 'collector_name', 'label': 'اسم المحصّل', 'old': '—', 'new': collector_name or '—'},
                    {'field': 'total_count', 'label': 'عدد الدفعات', 'old': '—', 'new': str(batch_obj.total_count)},
                    {'field': 'total_amount', 'label': 'إجمالي الكشف', 'old': '—', 'new': f'{batch_obj.total_amount:.2f}'},
                    {'field': 'cash_total', 'label': 'إجمالي النقدي', 'old': '—', 'new': f'{method_totals[CustomerPayment.METHOD_CASH]:.2f}'},
                    {'field': 'bank_transfer_total', 'label': 'إجمالي التحويلات', 'old': '—', 'new': f'{method_totals[CustomerPayment.METHOD_BANK_TRANSFER]:.2f}'},
                    {'field': 'cheque_total', 'label': 'إجمالي الشيكات', 'old': '—', 'new': f'{method_totals[CustomerPayment.METHOD_CHEQUE]:.2f}'},
                ],
            )

            fresh_batch = (
                PaymentCollectionBatch.objects.select_related('season', 'created_by')
                .prefetch_related(
                    Prefetch(
                        'payments',
                        queryset=CustomerPayment.objects.select_related(
                            'customer', 'season', 'collection_batch', 'cheque', 'created_by', 'cancelled_by'
                        ).order_by('payment_number', 'id'),
                    )
                )
                .get(pk=batch_obj.pk)
            )
            return Response(
                PaymentCollectionBatchSerializer(fresh_batch, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerPaymentViewSet.batch (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            customer_key = data.get('customer_id') or data.get('customer')
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار عميل صالح لتسجيل الدفعة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            amount, amt_err = _parse_positive_money(data.get('amount'), 'مبلغ الدفعة')
            if amt_err:
                return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_date = (data.get('payment_date') or '').strip() if data.get('payment_date') else ''
            if raw_date:
                payment_date = parse_date(_to_latin_digits(raw_date))
                if payment_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الدفعة غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                payment_date = date.today()

            payment_method = str(data.get('payment_method') or CustomerPayment.METHOD_CASH).strip().lower()
            valid_methods = {m[0] for m in CustomerPayment.METHOD_CHOICES}
            if payment_method not in valid_methods:
                return Response(
                    {'detail': 'طريقة الدفع غير صالحة (نقدي / تحويل بنكي / شيك / أخرى).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            reference_number = _to_latin_digits(data.get('reference_number') or '').strip()[:100]

            cheque_due_date = None
            drawer_name = ''
            cheque_number = ''
            bank_name = ''
            should_create_cheque = False

            if payment_method == CustomerPayment.METHOD_CHEQUE:
                has_drawer_key = 'drawer_name' in data
                drawer_name = str(data.get('drawer_name') or '').strip()
                if has_drawer_key and not drawer_name:
                    return Response(
                        {'detail': 'اسم صاحب الشيك (الساحب) مطلوب لربط الشيك بالمحفظة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if not drawer_name:
                    drawer_name = customer.name
                cheque_number = _to_latin_digits(
                    data.get('cheque_number') or reference_number or ''
                ).strip()[:100]
                if not cheque_number:
                    return Response(
                        {'detail': 'رقم الشيك مطلوب لربط الشيك بالمحفظة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                bank_name = str(data.get('bank_name') or '').strip()[:150]
                raw_due = str(
                    data.get('due_date') or data.get('cheque_due_date') or ''
                ).strip()
                if not raw_due:
                    return Response(
                        {'detail': 'تاريخ استحقاق الشيك مطلوب لربط الشيك بالمحفظة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                cheque_due_date = parse_date(_to_latin_digits(raw_due))
                if cheque_due_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ استحقاق الشيك غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                reference_number = cheque_number
                should_create_cheque = True

            notes = str(data.get('notes') or '').strip()
            payment_notes = notes
            if should_create_cheque:
                cheque_summary = f"شيك رقم {cheque_number} — الساحب: {drawer_name}"
                if bank_name:
                    cheque_summary += f" — بنك: {bank_name}"
                payment_notes = f"{cheque_summary} — {notes}" if notes else cheque_summary

            with transaction.atomic():
                # قفل الإعدادات والموسم والعميل لضمان التسلسل الذري ومنع التسجيل داخل موسم مقفل
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                Customer.objects.select_for_update(of=('self',)).get(pk=customer.pk)

                # ترقيم تسلسلي ذري للدفعات بدءاً من 5001 (بدون أي joins على select_for_update)
                latest_pay = (
                    CustomerPayment.objects.select_for_update(of=('self',))
                    .order_by('-payment_number')
                    .first()
                )
                if latest_pay is None or int(latest_pay.payment_number) < CUSTOMER_PAYMENT_START_NUMBER:
                    next_num = CUSTOMER_PAYMENT_START_NUMBER
                else:
                    next_num = int(latest_pay.payment_number) + 1

                payment = CustomerPayment.objects.create(
                    payment_number=next_num,
                    customer=customer,
                    season=locked_season,
                    payment_date=payment_date,
                    amount=amount,
                    payment_method=payment_method,
                    reference_number=reference_number,
                    cheque_due_date=cheque_due_date,
                    notes=payment_notes,
                    status=CustomerPayment.STATUS_ACTIVE,
                    created_by=actor,
                )

                if should_create_cheque:
                    CustomerCheque.objects.create(
                        season=locked_season,
                        drawer_name=drawer_name[:255],
                        cheque_number=cheque_number,
                        bank_name=bank_name,
                        amount=amount,
                        received_date=payment_date,
                        due_date=cheque_due_date,
                        received_from_customer=customer,
                        linked_payment=payment,
                        status=CustomerCheque.STATUS_IN_PORTFOLIO,
                        notes=notes,
                        created_by=actor,
                    )

            method_label = payment.get_payment_method_display()
            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"دفعة #{payment.payment_number} — {customer.name}",
                details=(
                    f"تسجيل دفعة/تحصيل رقم #{payment.payment_number} من العميل {customer.name} "
                    f"بمبلغ {payment.amount:.2f} ({method_label})"
                    + (f" — مرجع: {reference_number}" if reference_number else '')
                ),
                changes=[
                    {'field': 'payment_number', 'label': 'رقم الدفعة', 'old': '—', 'new': str(payment.payment_number)},
                    {'field': 'customer', 'label': 'العميل', 'old': '—', 'new': customer.name},
                    {'field': 'amount', 'label': 'المبلغ', 'old': '—', 'new': f'{payment.amount:.2f}'},
                    {'field': 'payment_method', 'label': 'طريقة الدفع', 'old': '—', 'new': method_label},
                    {'field': 'reference_number', 'label': 'رقم الشيك / التحويل', 'old': '—', 'new': reference_number or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=payment.pk)
            return Response(
                CustomerPaymentSerializer(fresh, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerPaymentViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        """إلغاء دفعة مسجلة بالخطأ دون حذفها (بصلاحية `accounting_cancel_invoice`)."""
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)
            cancel_reason = str(
                data.get('cancel_reason') or data.get('reason') or ''
            ).strip()

            with transaction.atomic():
                # قفل الصف بأمان كامل على PostgreSQL بدون LEFT OUTER JOIN
                payment = (
                    CustomerPayment.objects.select_for_update(of=('self',))
                    .select_related('customer')
                    .get(pk=obj.pk)
                )
                if payment.status == CustomerPayment.STATUS_CANCELLED:
                    return Response(
                        {'detail': f'الدفعة رقم #{payment.payment_number} ملغاة بالفعل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if payment.season_id:
                    pay_season = AccountingSeason.objects.select_for_update(of=('self',)).filter(
                        pk=payment.season_id
                    ).first()
                    if pay_season is not None and pay_season.status == AccountingSeason.STATUS_CLOSED:
                        return Response(
                            {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                linked_cheque = (
                    CustomerCheque.objects.select_for_update(of=('self',))
                    .filter(linked_payment=payment)
                    .first()
                )
                if linked_cheque is not None:
                    if linked_cheque.status in (
                        CustomerCheque.STATUS_COLLECTED,
                        CustomerCheque.STATUS_ENDORSED,
                        CustomerCheque.STATUS_BOUNCED,
                    ):
                        return Response(
                            {
                                'detail': (
                                    'لا يمكن إلغاء دفعة مرتبطة بشيك تم تحصيله أو تظهيره أو ارتداده.'
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if linked_cheque.status in (
                        CustomerCheque.STATUS_IN_PORTFOLIO,
                        CustomerCheque.STATUS_DEPOSITED,
                    ):
                        linked_cheque.status = CustomerCheque.STATUS_CANCELLED
                        linked_cheque.save(update_fields=['status', 'updated_at'])

                payment.status = CustomerPayment.STATUS_CANCELLED
                payment.cancelled_at = timezone.now()
                payment.cancelled_by = actor
                payment.cancel_reason = cancel_reason
                payment.save(
                    update_fields=['status', 'cancelled_at', 'cancelled_by', 'cancel_reason']
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='status_change',
                target_name=f"دفعة #{payment.payment_number} — {payment.customer.name}",
                details=(
                    f"إلغاء دفعة رقم #{payment.payment_number} للعميل {payment.customer.name} "
                    f"بمبلغ {payment.amount:.2f}"
                    + (f" — السبب: {cancel_reason}" if cancel_reason else '')
                ),
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'فعّالة', 'new': 'ملغاة'},
                    {'field': 'amount', 'label': 'المبلغ', 'old': f'{payment.amount:.2f}', 'new': 'ملغاة'},
                    {'field': 'cancel_reason', 'label': 'سبب الإلغاء', 'old': '—', 'new': cancel_reason or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=payment.pk)
            return Response(CustomerPaymentSerializer(fresh, context={'request': request}).data)
        except Exception:
            logger.exception(
                'Unexpected error in CustomerPaymentViewSet.cancel (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise


class SalesReturnInvoiceViewSet(BasePermViewSet):
    """
    فواتير مرتجع المبيعات (`/api/accounting/returns/`):
    - `GET /api/accounting/returns/`
    - `GET /api/accounting/returns/next-number/` (يبدأ من 2001)
    - `GET /api/accounting/returns/lookup-customer-model/?customer_id=<id>&code=<code>`
    - `POST /api/accounting/returns/` (التحقق من مشتريات العميل + إرجاع ذري لمخزن الإنتاج التام)
    - `POST /api/accounting/returns/<id>/cancel/` (بصلاحية `accounting_cancel_invoice` مع التحقق من توفر المخزون)
    """

    queryset = SalesReturnInvoice.objects.select_related(
        'customer', 'season', 'factory', 'created_by', 'cancelled_by'
    ).prefetch_related('items', 'items__model_item')
    serializer_class = SalesReturnInvoiceSerializer
    permission_classes = [CanAccessAccountingInvoices]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'فاتورة مرتجع'
    http_method_names = ['get', 'post', 'head', 'options']

    def get_permissions(self):
        if getattr(self, 'action', None) == 'cancel':
            return [CanCancelAccountingInvoice()]
        return [CanAccessAccountingInvoices()]

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        qs = self.get_queryset()
        if season is not None:
            qs = qs.filter(season=season)
        params = request.query_params

        status_filter = (params.get('status') or '').strip().lower()
        if status_filter in (
            SalesReturnInvoice.STATUS_ACTIVE,
            SalesReturnInvoice.STATUS_CANCELLED,
        ):
            qs = qs.filter(status=status_filter)

        customer_filter = (params.get('customer_id') or params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(customer=cust_obj)
            else:
                qs = qs.filter(customer__name__icontains=customer_filter)

        date_from = parse_date((params.get('date_from') or '').strip())
        if date_from:
            qs = qs.filter(return_date__gte=date_from)
        date_to = parse_date((params.get('date_to') or '').strip())
        if date_to:
            qs = qs.filter(return_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(customer__name__icontains=search)
                | Q(items__model_code__icontains=latin_q)
                | Q(reason__icontains=search)
                | Q(notes__icontains=search)
            )
            if latin_q.isdigit():
                q_filter |= Q(return_number=int(latin_q))
            qs = qs.filter(q_filter).distinct()

        sort = (params.get('sort') or 'number_desc').strip().lower()
        sort_map = {
            'number_desc': ('-return_number', '-id'),
            'number_asc': ('return_number', 'id'),
            'newest': ('-created_at', '-return_number'),
            'oldest': ('created_at', 'return_number'),
            'amount_desc': ('-total_amount', '-return_number'),
            'amount_asc': ('total_amount', '-return_number'),
            'date_desc': ('-return_date', '-return_number'),
            'date_asc': ('return_date', 'return_number'),
        }
        qs = qs.order_by(*sort_map.get(sort, sort_map['number_desc']))

        serializer = SalesReturnInvoiceSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='next-number')
    def next_number(self, request):
        """الرقم التسلسلي القادم لفاتورة المرتجع (يبدأ من 2001)."""
        return Response({'next_return_number': _compute_next_return_number()})

    @action(detail=False, methods=['get'], url_path='lookup-customer-model')
    def lookup_customer_model(self, request):
        """
        التحقق من أن العميل اشترى الموديل فعلياً في فواتير بيع فعّالة وحساب الكمية المتاحة للإرجاع.
        """
        customer_key = (
            request.query_params.get('customer_id')
            or request.query_params.get('customer')
            or ''
        ).strip()
        customer = resolve_by_id(Customer, customer_key)
        if customer is None:
            return Response(
                {'detail': 'يرجى اختيار العميل أولاً قبل إدخال كود الموديل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_code = (request.query_params.get('code') or '').strip()
        code = _to_latin_digits(raw_code).strip()
        if not code:
            return Response(
                {'detail': 'يرجى إدخال كود الموديل للبحث.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        model_item = (
            ModelItem.objects.select_related('factory')
            .filter(model_code__iexact=code)
            .order_by('is_deleted', '-id')
            .first()
        )
        if model_item is None:
            return Response(
                {'detail': 'هذا العميل لم يشترِ هذا الموديل من قبل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        stats = _get_customer_model_return_stats(customer, model_item)
        total_purchased = stats['total_purchased_pieces']
        total_returned = stats['total_returned_pieces']
        returnable = stats['returnable_pieces']
        latest_item = stats['latest_invoice_item']

        if total_purchased <= 0 or latest_item is None:
            return Response(
                {'detail': 'هذا العميل لم يشترِ هذا الموديل من قبل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if returnable <= 0:
            return Response(
                {'detail': 'تم إرجاع كامل الكمية المشتراة من هذا الموديل مسبقاً.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        latest_invoice = latest_item.invoice
        factory_obj = None
        if getattr(latest_invoice, 'factory_id', None):
            factory_obj = FactoryBrand.objects.filter(pk=latest_invoice.factory_id).first()
        if factory_obj is None and getattr(model_item, 'factory_id', None):
            factory_obj = model_item.factory

        unit_price = _quantize_money(Decimal(str(latest_item.unit_price or '0.00')))
        discount_pct = _quantize_money(
            Decimal(
                str(
                    latest_invoice.discount_percentage
                    if latest_invoice.discount_percentage is not None
                    else (customer.discount_percentage or Decimal('0.00'))
                )
            )
        )
        desc = latest_item.description or default_model_description(model_item)

        return Response({
            'model_id': get_ext_id(model_item),
            'model_db_id': model_item.pk,
            'model_code': model_item.model_code,
            'description': desc,
            'unit_price': float(unit_price),
            'discount_percentage': float(discount_pct),
            'total_purchased_pieces': total_purchased,
            'total_returned_pieces': total_returned,
            'returnable_pieces': returnable,
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'factory_logo_url': (factory_obj.logo_url or '') if factory_obj else '',
            'factory_subtitle': (getattr(factory_obj, 'subtitle', '') or '') if factory_obj else '',
            'factory_phone': (getattr(factory_obj, 'phone', '') or '') if factory_obj else '',
            'factory_address': (getattr(factory_obj, 'address', '') or '') if factory_obj else '',
            'factory_invoice_note': (getattr(factory_obj, 'invoice_note', '') or '') if factory_obj else '',
        })

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            customer_key = data.get('customer_id') or data.get('customer')
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار عميل صالح لإنشاء فاتورة المرتجع.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_date = (data.get('return_date') or '').strip() if data.get('return_date') else ''
            if raw_date:
                return_date = parse_date(_to_latin_digits(raw_date))
                if return_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ المرتجع غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                return_date = date.today()

            raw_items = data.get('items')
            if not isinstance(raw_items, list) or len(raw_items) == 0:
                return Response(
                    {'detail': 'يجب إضافة صنف واحد على الأقل داخل فاتورة المرتجع.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            factory_override = None
            if data.get('factory_id') or data.get('factory'):
                factory_override = resolve_by_id(
                    FactoryBrand, data.get('factory_id') or data.get('factory')
                )

            discount_override = None
            if 'discount_percentage' in data and data.get('discount_percentage') not in (None, ''):
                discount_override, disc_err = _parse_discount_percentage(
                    data.get('discount_percentage'), required=False
                )
                if disc_err:
                    return Response({'detail': disc_err}, status=status.HTTP_400_BAD_REQUEST)

            reason = str(data.get('reason') or '').strip()
            notes = str(data.get('notes') or '').strip()

            # التحقق المبدئي من الأصناف وحل معرفات الموديلات قبل القفل الذري
            parsed_rows = []
            model_pks = set()
            models_by_pk = {}
            for idx, raw_item in enumerate(raw_items, start=1):
                if not isinstance(raw_item, dict):
                    return Response(
                        {'detail': f'بيانات الصنف رقم {idx} غير صالحة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                model_obj = None
                m_key = raw_item.get('model_id') or raw_item.get('model_item')
                if m_key:
                    model_obj = resolve_by_id(ModelItem, m_key)
                if model_obj is None:
                    m_code = _to_latin_digits(raw_item.get('model_code') or '').strip()
                    if m_code:
                        model_obj = (
                            ModelItem.objects.filter(model_code__iexact=m_code)
                            .order_by('is_deleted', '-id')
                            .first()
                        )
                if model_obj is None:
                    return Response(
                        {'detail': 'هذا العميل لم يشترِ هذا الموديل من قبل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                raw_qty = _to_latin_digits(
                    raw_item.get('quantity_pieces') or raw_item.get('quantity') or ''
                ).strip()
                try:
                    qty = int(raw_qty)
                except (ValueError, TypeError):
                    return Response(
                        {'detail': f'الكمية المرتجعة للموديل ({model_obj.model_code}) يجب أن تكون عدداً صحيحاً موجباً.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if qty <= 0:
                    return Response(
                        {'detail': f'الكمية المرتجعة للموديل ({model_obj.model_code}) يجب أن تكون أكبر من صفر.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                parsed_rows.append({
                    'line_number': idx,
                    'model_pk': model_obj.pk,
                    'model_code': model_obj.model_code,
                    'quantity_pieces': qty,
                    'description_override': str(raw_item.get('description') or '').strip(),
                })
                model_pks.add(model_obj.pk)
                models_by_pk[model_obj.pk] = model_obj

            with transaction.atomic():
                # 1. قفل الإعدادات والموسم وصف العميل لمنع أي سباق متزامن أو كتابة داخل موسم مقفل
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                Customer.objects.select_for_update(of=('self',)).get(pk=customer.pk)

                # 2. قفل صفوف مخزن الإنتاج التام بترتيب ثابت بدون LEFT OUTER JOIN على علاقات nullable
                locked_stocks = {
                    s.model_id: s
                    for s in FinishedGoodsStock.objects.select_for_update(of=('self',))
                    .select_related('model')
                    .filter(model_id__in=sorted(model_pks))
                    .order_by('pk')
                }

                # 3. التحقق الصارم لكل موديل (مع تجميع الكميات المكررة في نفس فاتورة المرتجع)
                stats_cache = {}
                cumulative_by_model = {}
                prepared_items = []
                subtotal = Decimal('0.00')
                total_pieces = 0
                inferred_factory = factory_override
                inferred_discount_pct = None
                first_model_code = None

                for row in parsed_rows:
                    m_pk = row['model_pk']
                    model_obj = models_by_pk[m_pk]

                    if m_pk not in stats_cache:
                        stats_cache[m_pk] = _get_customer_model_return_stats(customer, model_obj)
                    m_stats = stats_cache[m_pk]

                    if m_stats['total_purchased_pieces'] <= 0 or m_stats['latest_invoice_item'] is None:
                        return Response(
                            {'detail': 'هذا العميل لم يشترِ هذا الموديل من قبل.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                    returnable = m_stats['returnable_pieces']
                    if returnable <= 0:
                        return Response(
                            {'detail': 'تم إرجاع كامل الكمية المشتراة من هذا الموديل مسبقاً.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                    qty = row['quantity_pieces']
                    new_cum = cumulative_by_model.get(m_pk, 0) + qty
                    if new_cum > returnable:
                        return Response(
                            {
                                'detail': (
                                    f"الكمية المرتجعة للموديل ({model_obj.model_code}) هي ({new_cum}) قطعة، "
                                    f"بينما أقصى كمية متاحة للإرجاع لهذا العميل هي ({returnable}) قطعة فقط."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    cumulative_by_model[m_pk] = new_cum

                    latest_item = m_stats['latest_invoice_item']
                    latest_inv = latest_item.invoice

                    item_disc_pct = _quantize_money(
                        Decimal(
                            str(
                                latest_inv.discount_percentage
                                if latest_inv.discount_percentage is not None
                                else (customer.discount_percentage or Decimal('0.00'))
                            )
                        )
                    )
                    if inferred_discount_pct is None:
                        inferred_discount_pct = item_disc_pct
                        first_model_code = model_obj.model_code
                    elif item_disc_pct != inferred_discount_pct and discount_override is None:
                        return Response(
                            {
                                'detail': (
                                    f"لا يمكن دمج أصناف مباعة بنسب خصم مختلفة في فاتورة مرتجع واحدة: "
                                    f"الموديل ({first_model_code}) بخصم {float(inferred_discount_pct):g}% "
                                    f"والموديل ({model_obj.model_code}) بخصم {float(item_disc_pct):g}% "
                                    f"— يرجى إصدار فاتورة مرتجع مستقلة لكل نسبة خصم."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                    if inferred_factory is None:
                        fac_id = getattr(latest_inv, 'factory_id', None) or getattr(model_obj, 'factory_id', None)
                        if fac_id:
                            inferred_factory = FactoryBrand.objects.filter(pk=fac_id).first()

                    unit_price = _quantize_money(Decimal(str(latest_item.unit_price or '0.00')))
                    line_total = _quantize_money(Decimal(qty) * unit_price)
                    subtotal += line_total
                    total_pieces += qty

                    desc = (
                        row['description_override']
                        or latest_item.description
                        or default_model_description(model_obj)
                    )[:255]

                    prepared_items.append({
                        'line_number': row['line_number'],
                        'model_item': model_obj,
                        'model_code': model_obj.model_code,
                        'description': desc,
                        'quantity_pieces': qty,
                        'unit_price': unit_price,
                        'line_total': line_total,
                    })

                subtotal = _quantize_money(subtotal)
                server_discount_pct = (
                    inferred_discount_pct
                    if inferred_discount_pct is not None
                    else _quantize_money(Decimal(str(customer.discount_percentage or Decimal('0.00'))))
                )
                if discount_override is not None:
                    req_profile = resolve_request_user_profile(request)
                    can_lower_discount = bool(
                        is_sudo_profile(req_profile)
                        or (req_profile is not None and req_profile.has_perm('manage_permissions'))
                    )
                    if discount_override < server_discount_pct and not can_lower_discount:
                        return Response(
                            {
                                'detail': (
                                    f'لا يمكن تقليل نسبة خصم المرتجع ({discount_override}%) عن نسبة خصم '
                                    f'الفاتورة الأصلية ({server_discount_pct}%) بدون صلاحية الإدارة العليا.'
                                )
                            },
                            status=status.HTTP_403_FORBIDDEN,
                        )
                    discount_pct = discount_override
                else:
                    discount_pct = server_discount_pct

                discount_amount = _quantize_money(subtotal * discount_pct / Decimal('100'))
                total_amount = _quantize_money(subtotal - discount_amount)

                # 4. توليد رقم فاتورة المرتجع التسلسلي ذرياً بدءاً من 2001 (بدون joins)
                latest_return = (
                    SalesReturnInvoice.objects.select_for_update(of=('self',))
                    .order_by('-return_number')
                    .first()
                )
                if latest_return is None or int(latest_return.return_number) < SALES_RETURN_START_NUMBER:
                    next_num = SALES_RETURN_START_NUMBER
                else:
                    next_num = int(latest_return.return_number) + 1

                sales_return = SalesReturnInvoice.objects.create(
                    return_number=next_num,
                    customer=customer,
                    season=locked_season,
                    factory=inferred_factory,
                    return_date=return_date,
                    subtotal=subtotal,
                    discount_percentage=discount_pct,
                    discount_amount=discount_amount,
                    total_amount=total_amount,
                    total_items_count=len(prepared_items),
                    total_pieces_count=total_pieces,
                    status=SalesReturnInvoice.STATUS_ACTIVE,
                    reason=reason,
                    notes=notes,
                    created_by=actor,
                )

                SalesReturnItem.objects.bulk_create([
                    SalesReturnItem(sales_return=sales_return, **item_data)
                    for item_data in prepared_items
                ])

                # 5. إعادة الكميات المرتجعة ذرياً إلى مخزن الإنتاج التام (تقليل المباع فيزيد المتاح فوراً)
                for m_id, return_qty in cumulative_by_model.items():
                    stock = locked_stocks.get(m_id)
                    if stock is not None:
                        stock.total_sold_pieces = max(
                            0, int(stock.total_sold_pieces or 0) - int(return_qty)
                        )
                        stock.save(update_fields=['total_sold_pieces', 'updated_at'])

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"فاتورة مرتجع #{sales_return.return_number} — {customer.name}",
                details=(
                    f"إنشاء فاتورة مرتجع مبيعات رقم #{sales_return.return_number} للعميل {customer.name} "
                    f"({sales_return.total_items_count} أصناف / {sales_return.total_pieces_count} قطعة) "
                    f"— قبل الخصم: {sales_return.subtotal:.2f} | خصم: {float(sales_return.discount_percentage):g}% "
                    f"({sales_return.discount_amount:.2f}) | صافي المرتجع: {sales_return.total_amount:.2f}"
                ),
                changes=[
                    {'field': 'return_number', 'label': 'رقم فاتورة المرتجع', 'old': '—', 'new': str(sales_return.return_number)},
                    {'field': 'customer', 'label': 'العميل', 'old': '—', 'new': customer.name},
                    {'field': 'subtotal', 'label': 'إجمالي قبل الخصم', 'old': '—', 'new': f'{sales_return.subtotal:.2f}'},
                    {'field': 'discount_percentage', 'label': 'نسبة الخصم %', 'old': '—', 'new': f'{float(sales_return.discount_percentage):g}%'},
                    {'field': 'discount_amount', 'label': 'قيمة الخصم', 'old': '—', 'new': f'{sales_return.discount_amount:.2f}'},
                    {'field': 'total_amount', 'label': 'صافي المرتجع', 'old': '—', 'new': f'{sales_return.total_amount:.2f}'},
                ],
            )

            fresh = self.get_queryset().get(pk=sales_return.pk)
            return Response(
                SalesReturnInvoiceSerializer(fresh, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in SalesReturnInvoiceViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        """
        إلغاء فاتورة مرتجع مبيعات (بصلاحية `accounting_cancel_invoice`):
        - يحوّل حالتها إلى `cancelled` دون حذفها.
        - يعيد خصم القطع من مخزن الإنتاج التام (`total_sold_pieces += qty`) بعد التحقق من توفرها.
        """
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)
            cancel_reason = str(
                data.get('cancel_reason') or data.get('reason') or ''
            ).strip()

            with transaction.atomic():
                # قفل صف المرتجع بدون LEFT OUTER JOIN على علاقات nullable (متوافق مع PostgreSQL)
                sales_return = (
                    SalesReturnInvoice.objects.select_for_update(of=('self',))
                    .select_related('customer')
                    .prefetch_related('items', 'items__model_item')
                    .get(pk=obj.pk)
                )
                if sales_return.status == SalesReturnInvoice.STATUS_CANCELLED:
                    return Response(
                        {'detail': f'فاتورة المرتجع رقم #{sales_return.return_number} ملغاة بالفعل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if sales_return.season_id:
                    ret_season = AccountingSeason.objects.select_for_update(of=('self',)).filter(
                        pk=sales_return.season_id
                    ).first()
                    if ret_season is not None and ret_season.status == AccountingSeason.STATUS_CLOSED:
                        return Response(
                            {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                qty_by_model = {}
                code_by_model = {}
                for item in sales_return.items.all():
                    qty_by_model[item.model_item_id] = (
                        qty_by_model.get(item.model_item_id, 0) + int(item.quantity_pieces or 0)
                    )
                    code_by_model[item.model_item_id] = item.model_code

                if qty_by_model:
                    locked_stocks = {
                        s.model_id: s
                        for s in FinishedGoodsStock.objects.select_for_update(of=('self',))
                        .select_related('model')
                        .filter(model_id__in=sorted(qty_by_model.keys()))
                        .order_by('pk')
                    }
                    # التحقق من توفر القطع في مخزن الإنتاج التام قبل إعادة خصمها
                    for m_id, deduct_qty in qty_by_model.items():
                        stock = locked_stocks.get(m_id)
                        available = int(stock.available_pieces) if stock is not None else 0
                        if stock is None or available < int(deduct_qty):
                            m_code = code_by_model.get(m_id) or str(m_id)
                            return Response(
                                {
                                    'detail': (
                                        f"لا يمكن إلغاء فاتورة المرتجع لأن المتاح حالياً في مخزن الإنتاج التام "
                                        f"للموديل ({m_code}) هو ({available}) قطعة فقط، بينما المطلوب إعادة خصمه ({deduct_qty}) قطعة."
                                    )
                                },
                                status=status.HTTP_400_BAD_REQUEST,
                            )

                    for m_id, deduct_qty in qty_by_model.items():
                        stock = locked_stocks[m_id]
                        stock.total_sold_pieces = int(stock.total_sold_pieces or 0) + int(deduct_qty)
                        stock.save(update_fields=['total_sold_pieces', 'updated_at'])

                sales_return.status = SalesReturnInvoice.STATUS_CANCELLED
                sales_return.cancelled_at = timezone.now()
                sales_return.cancelled_by = actor
                sales_return.cancel_reason = cancel_reason
                sales_return.save(
                    update_fields=['status', 'cancelled_at', 'cancelled_by', 'cancel_reason']
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='status_change',
                target_name=f"فاتورة مرتجع #{sales_return.return_number} — {sales_return.customer.name}",
                details=(
                    f"إلغاء فاتورة مرتجع رقم #{sales_return.return_number} للعميل {sales_return.customer.name} "
                    f"بقيمة {sales_return.total_amount:.2f} وإعادة خصم {sales_return.total_pieces_count} قطعة من مخزن الإنتاج التام"
                    + (f" — السبب: {cancel_reason}" if cancel_reason else '')
                ),
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'فعّالة', 'new': 'ملغاة'},
                    {'field': 'total_amount', 'label': 'صافي المرتجع', 'old': f'{sales_return.total_amount:.2f}', 'new': 'ملغاة'},
                    {'field': 'cancel_reason', 'label': 'سبب الإلغاء', 'old': '—', 'new': cancel_reason or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=sales_return.pk)
            return Response(
                SalesReturnInvoiceSerializer(fresh, context={'request': request}).data
            )
        except Exception:
            logger.exception(
                'Unexpected error in SalesReturnInvoiceViewSet.cancel (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise


def _parse_non_negative_money(raw_value, field_label: str = 'المبلغ'):
    """تحليل مبلغ مالي غير سالب بدقة Decimal (>= 0)."""
    if raw_value is None or str(raw_value).strip() == '':
        return Decimal('0.00'), None
    cleaned = _to_latin_digits(raw_value).strip().replace(',', '')
    try:
        parsed = Decimal(cleaned)
        if not parsed.is_finite():
            raise InvalidOperation
    except (InvalidOperation, ValueError, TypeError):
        return None, f'{field_label} يجب أن يكون رقماً صالحاً.'
    if parsed < Decimal('0'):
        return None, f'{field_label} لا يمكن أن يكون سالباً.'
    return _quantize_money(parsed), None


def _get_cheque_alert_days_before() -> int:
    settings_obj = GlobalSettings.get_solo()
    raw = getattr(settings_obj, 'cheque_alert_days_before', 5)
    try:
        val = int(raw)
    except (TypeError, ValueError):
        val = 5
    return max(1, min(60, val))


def _resolve_cheque_image_from_request(request, data):
    """يعالج صورة الشيك سواءً رُفعت كملف multipart أو مُرِّرت كرابط/Base64 في image_url."""
    uploaded = request.FILES.get('image') or request.FILES.get('file')
    if uploaded is not None:
        try:
            res = upload_image_file(uploaded, folder='cheques')
            return res.get('url') or '', None
        except DjangoValidationError as exc:
            detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return None, detail
    if 'image_url' in data:
        raw_url = data.get('image_url')
        if raw_url is None or str(raw_url).strip() == '':
            return '', None
        cleaned = clean_image_value(str(raw_url), 'cheques', 'صورة الشيك')
        return cleaned, None
    return None, None


class CustomerChequeViewSet(BasePermViewSet):
    """
    نظام محفظة الشيكات الكامل (`/api/accounting/cheques/`):
    - استلام شيك جديد مع صورة الشيك والخصم الفوري الذري من حساب العميل عبر CustomerPayment.
    - تظهير / خروج الشيك لطرف تاني (`POST /<id>/endorse/`).
    - تغيير الحالة بين `in_portfolio` / `deposited` / `collected` (`POST /<id>/status/`).
    - تسجيل الشيك كمرتد بدون إلغاء دفعة العميل أو عكس رصيده (`POST /<id>/mark-bounced/`).
    - متابعة وتحديث التحصيل اليدوي للشيك المرتد (`POST /<id>/manual-collection/`).
    - الفحص الفوري لصاحب الشيك (`GET /check-drawer/?name=...`).
    - قائمة أصحاب الشيكات السيئة المجمّعة تلقائياً + القائمة اليدوية (`GET/POST/DELETE /bad-drawers/`).
    - إعدادات وتنبيهات الاستحقاق (`GET/PATCH /alert-settings/`).
    """

    queryset = CustomerCheque.objects.select_related(
        'season', 'received_from_customer', 'linked_payment', 'created_by'
    )
    serializer_class = CustomerChequeSerializer
    permission_classes = [CanAccessAccounting]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'شيك عميل'
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']

    def get_permissions(self):
        action_name = getattr(self, 'action', None)
        method = (getattr(self.request, 'method', '') or '').upper()
        if action_name == 'delete_bad_drawer':
            return [CanManageAccountingAdmin()]
        if action_name == 'bad_drawers' and method == 'DELETE':
            return [CanManageAccountingAdmin()]
        if action_name == 'alert_settings' and method == 'PATCH':
            return [CanManageAccountingAdmin()]
        if action_name == 'customers_options':
            return [CanAccessAccountingCustomers()]
        return [CanAccessAccounting()]

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'لا يُسمح بحذف الشيكات من الحافظة حفاظاً على التسلسل المحاسبي.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @action(detail=False, methods=['get'], url_path='customers')
    def customers_options(self, request):
        """قائمة العملاء المنسدلة لاختيار العميل الوارد منه الشيك (لكل من يملك صلاحية الحسابات)."""
        qs = Customer.objects.filter(is_active=True).order_by('name', 'id')
        return Response([
            {
                'id': get_ext_id(c),
                'db_id': c.pk,
                'name': c.name,
                'phone': c.phone or '',
            }
            for c in qs
        ])

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        alert_days = _get_cheque_alert_days_before()
        qs = self.get_queryset()
        if season is not None:
            qs = qs.filter(season=season)

        params = request.query_params
        status_filter = (params.get('status') or '').strip().lower()
        valid_statuses = {c[0] for c in CustomerCheque.STATUS_CHOICES}
        if status_filter in valid_statuses:
            qs = qs.filter(status=status_filter)

        customer_filter = (params.get('customer_id') or params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(received_from_customer=cust_obj)
            else:
                qs = qs.filter(received_from_customer__name__icontains=customer_filter)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            norm_q = normalize_arabic_drawer_name(search)
            q_filter = (
                Q(drawer_name__icontains=search)
                | Q(cheque_number__icontains=latin_q)
                | Q(bank_name__icontains=search)
                | Q(received_from_customer__name__icontains=search)
                | Q(endorsed_to_name__icontains=search)
                | Q(notes__icontains=search)
            )
            if norm_q:
                q_filter |= Q(drawer_name_normalized__icontains=norm_q)
            qs = qs.filter(q_filter)

        due_soon = parse_bool_flag(params.get('due_soon'), default=False)
        if due_soon:
            cutoff = date.today() + timedelta(days=alert_days)
            qs = qs.filter(
                status__in=[
                    CustomerCheque.STATUS_IN_PORTFOLIO,
                    CustomerCheque.STATUS_DEPOSITED,
                ],
                due_date__lte=cutoff,
            ).order_by('due_date', '-created_at', '-id')
        else:
            qs = qs.order_by('-received_date', '-created_at', '-id')

        serializer = CustomerChequeSerializer(
            qs,
            many=True,
            context={'request': request, 'cheque_alert_days_before': alert_days},
        )
        return Response(serializer.data)

    def retrieve(self, request, *args, **kwargs):
        obj = self.get_object()
        alert_days = _get_cheque_alert_days_before()
        return Response(
            CustomerChequeSerializer(
                obj,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    def create(self, request, *args, **kwargs):
        try:
            data = request.data
            actor = safe_actor_profile(request)

            customer_key = (
                data.get('received_from_customer_id')
                or data.get('received_from_customer')
                or data.get('customer_id')
                or data.get('customer')
            )
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار العميل الوارد منه الشيك.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(
                {
                    'season_id': data.get('season_id'),
                    'season': data.get('season'),
                }
            )
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            drawer_name = str(data.get('drawer_name') or '').strip()
            if not drawer_name:
                return Response(
                    {'detail': 'اسم صاحب الشيك (الساحب) مطلوب.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            cheque_number = _to_latin_digits(data.get('cheque_number') or '').strip()[:100]
            if not cheque_number:
                return Response(
                    {'detail': 'رقم الشيك مطلوب.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            bank_name = str(data.get('bank_name') or '').strip()[:150]

            amount, amt_err = _parse_positive_money(data.get('amount'), 'مبلغ الشيك')
            if amt_err:
                return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_received = str(data.get('received_date') or '').strip()
            if raw_received:
                received_date = parse_date(_to_latin_digits(raw_received))
                if received_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الاستلام غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                received_date = date.today()

            raw_due = str(data.get('due_date') or '').strip()
            if not raw_due:
                return Response(
                    {'detail': 'تاريخ استحقاق الشيك مطلوب.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            due_date = parse_date(_to_latin_digits(raw_due))
            if due_date is None:
                return Response(
                    {'detail': 'صيغة تاريخ استحقاق الشيك غير صالحة (YYYY-MM-DD).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            resolved_image_url, img_err = _resolve_cheque_image_from_request(request, data)
            if img_err:
                return Response({'detail': img_err}, status=status.HTTP_400_BAD_REQUEST)
            image_url = resolved_image_url or ''

            notes = str(data.get('notes') or '').strip()
            payment_notes = f"شيك رقم {cheque_number} — الساحب: {drawer_name}"
            if bank_name:
                payment_notes += f" — بنك: {bank_name}"
            if notes:
                payment_notes += f" — {notes}"

            with transaction.atomic():
                GlobalSettings.objects.select_for_update(of=('self',)).get(
                    pk=GlobalSettings.get_solo().pk
                )
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                Customer.objects.select_for_update(of=('self',)).get(pk=customer.pk)

                latest_pay = (
                    CustomerPayment.objects.select_for_update(of=('self',))
                    .order_by('-payment_number')
                    .first()
                )
                if latest_pay is None or int(latest_pay.payment_number) < CUSTOMER_PAYMENT_START_NUMBER:
                    next_num = CUSTOMER_PAYMENT_START_NUMBER
                else:
                    next_num = int(latest_pay.payment_number) + 1

                payment = CustomerPayment.objects.create(
                    payment_number=next_num,
                    customer=customer,
                    season=locked_season,
                    payment_date=received_date,
                    amount=amount,
                    payment_method=CustomerPayment.METHOD_CHEQUE,
                    reference_number=cheque_number,
                    cheque_due_date=due_date,
                    notes=payment_notes,
                    status=CustomerPayment.STATUS_ACTIVE,
                    created_by=actor,
                )

                cheque = CustomerCheque.objects.create(
                    season=locked_season,
                    drawer_name=drawer_name[:255],
                    cheque_number=cheque_number,
                    bank_name=bank_name,
                    amount=amount,
                    received_date=received_date,
                    due_date=due_date,
                    image_url=image_url,
                    received_from_customer=customer,
                    linked_payment=payment,
                    status=CustomerCheque.STATUS_IN_PORTFOLIO,
                    notes=notes,
                    created_by=actor,
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"شيك #{cheque.cheque_number} — {cheque.drawer_name}",
                details=(
                    f"استلام شيك رقم #{cheque.cheque_number} من العميل {customer.name} "
                    f"(الساحب: {cheque.drawer_name}) بمبلغ {cheque.amount:.2f} "
                    f"يستحق في {cheque.due_date.isoformat()} — تم خصمه فوراً عبر دفعة #{payment.payment_number}"
                ),
                changes=[
                    {'field': 'cheque_number', 'label': 'رقم الشيك', 'old': '—', 'new': cheque.cheque_number},
                    {'field': 'drawer_name', 'label': 'صاحب الشيك', 'old': '—', 'new': cheque.drawer_name},
                    {'field': 'customer', 'label': 'العميل', 'old': '—', 'new': customer.name},
                    {'field': 'amount', 'label': 'المبلغ', 'old': '—', 'new': f'{cheque.amount:.2f}'},
                    {'field': 'due_date', 'label': 'تاريخ الاستحقاق', 'old': '—', 'new': cheque.due_date.isoformat()},
                    {'field': 'linked_payment', 'label': 'رقم الدفعة المرتبطة', 'old': '—', 'new': f'#{payment.payment_number}'},
                ],
            )

            alert_days = _get_cheque_alert_days_before()
            fresh = self.get_queryset().get(pk=cheque.pk)
            return Response(
                CustomerChequeSerializer(
                    fresh,
                    context={'request': request, 'cheque_alert_days_before': alert_days},
                ).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerChequeViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    def partial_update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data
        changes = []

        with transaction.atomic():
            cheque = CustomerCheque.objects.select_for_update(of=('self',)).get(pk=obj.pk)
            if cheque.status == CustomerCheque.STATUS_CANCELLED:
                return Response(
                    {'detail': 'لا يمكن تعديل بيانات شيك ملغى.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if cheque.season_id:
                season = AccountingSeason.objects.select_for_update(of=('self',)).filter(
                    pk=cheque.season_id
                ).first()
                if season is not None and season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            if 'drawer_name' in data:
                new_drawer = str(data.get('drawer_name') or '').strip()
                if not new_drawer:
                    return Response(
                        {'detail': 'اسم صاحب الشيك (الساحب) مطلوب.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_drawer[:255] != cheque.drawer_name:
                    changes.append({'field': 'drawer_name', 'label': 'صاحب الشيك', 'old': cheque.drawer_name, 'new': new_drawer[:255]})
                    cheque.drawer_name = new_drawer[:255]

            if 'cheque_number' in data:
                new_num = _to_latin_digits(data.get('cheque_number') or '').strip()[:100]
                if not new_num:
                    return Response(
                        {'detail': 'رقم الشيك مطلوب.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_num != cheque.cheque_number:
                    changes.append({'field': 'cheque_number', 'label': 'رقم الشيك', 'old': cheque.cheque_number, 'new': new_num})
                    cheque.cheque_number = new_num

            if 'bank_name' in data:
                new_bank = str(data.get('bank_name') or '').strip()[:150]
                if new_bank != (cheque.bank_name or ''):
                    changes.append({'field': 'bank_name', 'label': 'البنك', 'old': cheque.bank_name or '—', 'new': new_bank or '—'})
                    cheque.bank_name = new_bank

            if 'due_date' in data and str(data.get('due_date') or '').strip():
                parsed_due = parse_date(_to_latin_digits(str(data.get('due_date')).strip()))
                if parsed_due is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الاستحقاق غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if parsed_due != cheque.due_date:
                    changes.append({'field': 'due_date', 'label': 'تاريخ الاستحقاق', 'old': str(cheque.due_date), 'new': str(parsed_due)})
                    cheque.due_date = parsed_due

            if 'received_date' in data and str(data.get('received_date') or '').strip():
                parsed_rec = parse_date(_to_latin_digits(str(data.get('received_date')).strip()))
                if parsed_rec is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الاستلام غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if parsed_rec != cheque.received_date:
                    changes.append({'field': 'received_date', 'label': 'تاريخ الاستلام', 'old': str(cheque.received_date), 'new': str(parsed_rec)})
                    cheque.received_date = parsed_rec

            if 'notes' in data:
                new_notes = str(data.get('notes') or '').strip()
                if new_notes != (cheque.notes or ''):
                    changes.append({'field': 'notes', 'label': 'ملاحظات', 'old': cheque.notes or '—', 'new': new_notes or '—'})
                    cheque.notes = new_notes

            resolved_img, img_err = _resolve_cheque_image_from_request(request, data)
            if img_err:
                return Response({'detail': img_err}, status=status.HTTP_400_BAD_REQUEST)
            if resolved_img is not None and resolved_img != (cheque.image_url or ''):
                changes.append({'field': 'image_url', 'label': 'صورة الشيك', 'old': 'صورة سابقة' if cheque.image_url else '—', 'new': 'تم تحديث الصورة' if resolved_img else '—'})
                cheque.image_url = resolved_img

            cheque.save()

            if cheque.linked_payment_id:
                lp = CustomerPayment.objects.select_for_update(of=('self',)).filter(
                    pk=cheque.linked_payment_id
                ).first()
                if lp is not None and lp.status == CustomerPayment.STATUS_ACTIVE:
                    lp_fields = []
                    if lp.reference_number != cheque.cheque_number:
                        lp.reference_number = cheque.cheque_number
                        lp_fields.append('reference_number')
                    if lp.cheque_due_date != cheque.due_date:
                        lp.cheque_due_date = cheque.due_date
                        lp_fields.append('cheque_due_date')
                    if lp_fields:
                        lp.save(update_fields=lp_fields)

        if changes:
            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='update',
                target_name=f"شيك #{cheque.cheque_number} — {cheque.drawer_name}",
                details=f"تعديل بيانات الشيك رقم #{cheque.cheque_number}",
                changes=changes,
            )

        alert_days = _get_cheque_alert_days_before()
        fresh = self.get_queryset().get(pk=cheque.pk)
        return Response(
            CustomerChequeSerializer(
                fresh,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    @action(detail=True, methods=['post'], url_path='endorse')
    def endorse(self, request, pk=None):
        """تظهير / خروج الشيك لطرف تاني (يُخفي تنبيه الاستحقاق تلقائياً)."""
        obj = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}

        endorsed_to_name = str(data.get('endorsed_to_name') or '').strip()
        if not endorsed_to_name:
            return Response(
                {'detail': 'اسم الطرف المُظهَّر إليه الشيك مطلوب.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_date = str(data.get('endorsed_date') or '').strip()
        if raw_date:
            endorsed_date = parse_date(_to_latin_digits(raw_date))
            if endorsed_date is None:
                return Response(
                    {'detail': 'صيغة تاريخ التظهير غير صالحة (YYYY-MM-DD).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            endorsed_date = date.today()

        endorsed_notes = str(data.get('endorsed_notes') or '').strip()

        with transaction.atomic():
            cheque = CustomerCheque.objects.select_for_update(of=('self',)).get(pk=obj.pk)

            if cheque.status in (
                CustomerCheque.STATUS_COLLECTED,
                CustomerCheque.STATUS_BOUNCED,
                CustomerCheque.STATUS_CANCELLED,
            ):
                return Response(
                    {'detail': 'لا يمكن تظهير شيك تم تحصيله بالفعل أو شيك مرتد أو ملغى.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            old_status_label = cheque.get_status_display()
            cheque.status = CustomerCheque.STATUS_ENDORSED
            cheque.endorsed_to_name = endorsed_to_name[:255]
            cheque.endorsed_date = endorsed_date
            cheque.endorsed_notes = endorsed_notes
            cheque.save(
                update_fields=[
                    'status',
                    'endorsed_to_name',
                    'endorsed_date',
                    'endorsed_notes',
                    'updated_at',
                ]
            )

        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='status_change',
            target_name=f"شيك #{cheque.cheque_number} — {cheque.drawer_name}",
            details=(
                f"تظهير / خروج شيك رقم #{cheque.cheque_number} بمبلغ {cheque.amount:.2f} "
                f"إلى «{cheque.endorsed_to_name}» بتاريخ {cheque.endorsed_date.isoformat()}"
            ),
            changes=[
                {'field': 'status', 'label': 'الحالة', 'old': old_status_label, 'new': 'مُظهَّر / خرج لطرف تاني'},
                {'field': 'endorsed_to_name', 'label': 'مُظهَّر إلى', 'old': '—', 'new': cheque.endorsed_to_name},
                {'field': 'endorsed_date', 'label': 'تاريخ التظهير', 'old': '—', 'new': cheque.endorsed_date.isoformat()},
            ],
        )

        alert_days = _get_cheque_alert_days_before()
        fresh = self.get_queryset().get(pk=cheque.pk)
        return Response(
            CustomerChequeSerializer(
                fresh,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    @action(detail=True, methods=['post'], url_path='status')
    def change_status(self, request, pk=None):
        """تغيير حالة الشيك بين (في الحافظة / في البنك للتحصيل / تم التحصيل)."""
        obj = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        new_status = str(data.get('status') or '').strip().lower()
        allowed_statuses = (
            CustomerCheque.STATUS_IN_PORTFOLIO,
            CustomerCheque.STATUS_DEPOSITED,
            CustomerCheque.STATUS_COLLECTED,
        )
        if new_status not in allowed_statuses:
            return Response(
                {'detail': 'الحالة المطلوبة غير صالحة (in_portfolio / deposited / collected).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            cheque = CustomerCheque.objects.select_for_update(of=('self',)).get(pk=obj.pk)

            if cheque.status == CustomerCheque.STATUS_CANCELLED:
                return Response(
                    {'detail': 'لا يمكن تغيير حالة شيك ملغى.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if cheque.status == CustomerCheque.STATUS_BOUNCED:
                return Response(
                    {'detail': 'الشيك مسجل كمرتد ويُتابع عبر شاشة الشيكات المرتدة والتحصيل اليدوي.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            old_label = cheque.get_status_display()
            was_endorsed = cheque.status == CustomerCheque.STATUS_ENDORSED
            cheque.status = new_status
            update_fields = ['status', 'updated_at']
            if was_endorsed:
                cheque.endorsed_to_name = ''
                cheque.endorsed_date = None
                cheque.endorsed_notes = ''
                update_fields.extend(['endorsed_to_name', 'endorsed_date', 'endorsed_notes'])
            cheque.save(update_fields=update_fields)
            new_label = cheque.get_status_display()

        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='status_change',
            target_name=f"شيك #{cheque.cheque_number} — {cheque.drawer_name}",
            details=f"تحديث حالة شيك رقم #{cheque.cheque_number} من «{old_label}» إلى «{new_label}»",
            changes=[
                {'field': 'status', 'label': 'الحالة', 'old': old_label, 'new': new_label},
            ],
        )

        alert_days = _get_cheque_alert_days_before()
        fresh = self.get_queryset().get(pk=cheque.pk)
        return Response(
            CustomerChequeSerializer(
                fresh,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    @action(detail=True, methods=['post'], url_path='mark-bounced')
    def mark_bounced(self, request, pk=None):
        """
        تسجيل الشيك كمرتد:
        قاعدة محاسبية حاسمة: لا يتم إلغاء `linked_payment` ولا عكس رصيد العميل أبداً!
        ينتقل الشيك إلى قائمة «الشيكات المرتدة» بحالة `manual_collection_status='pending'` للتحصيل اليدوي.
        """
        obj = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}

        raw_date = str(data.get('bounced_date') or '').strip()
        if raw_date:
            bounced_date = parse_date(_to_latin_digits(raw_date))
            if bounced_date is None:
                return Response(
                    {'detail': 'صيغة تاريخ الارتداد غير صالحة (YYYY-MM-DD).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            bounced_date = date.today()

        bounce_reason = str(data.get('bounce_reason') or data.get('reason') or '').strip()

        with transaction.atomic():
            cheque = CustomerCheque.objects.select_for_update(of=('self',)).get(pk=obj.pk)

            if cheque.status == CustomerCheque.STATUS_BOUNCED:
                return Response(
                    {'detail': f'الشيك رقم #{cheque.cheque_number} مسجل كمرتد بالفعل.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if cheque.status in (
                CustomerCheque.STATUS_COLLECTED,
                CustomerCheque.STATUS_CANCELLED,
            ):
                return Response(
                    {'detail': 'لا يمكن تحويل شيك تم تحصيله بالفعل أو شيك ملغى إلى مرتد.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            old_label = cheque.get_status_display()
            cheque.status = CustomerCheque.STATUS_BOUNCED
            cheque.bounced_date = bounced_date
            cheque.bounce_reason = bounce_reason
            cheque.manual_collection_status = CustomerCheque.MANUAL_STATUS_PENDING
            cheque.save(
                update_fields=[
                    'status',
                    'bounced_date',
                    'bounce_reason',
                    'manual_collection_status',
                    'updated_at',
                ]
            )

        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='status_change',
            target_name=f"شيك #{cheque.cheque_number} — {cheque.drawer_name}",
            details=(
                f"تسجيل شيك رقم #{cheque.cheque_number} بمبلغ {cheque.amount:.2f} كمرتد "
                f"(بدون إلغاء دفعة العميل أو عكس رصيده — يُتابع للتحصيل اليدوي)"
                + (f" — السبب: {bounce_reason}" if bounce_reason else '')
            ),
            changes=[
                {'field': 'status', 'label': 'الحالة', 'old': old_label, 'new': 'مرتد'},
                {'field': 'bounced_date', 'label': 'تاريخ الارتداد', 'old': '—', 'new': bounced_date.isoformat()},
                {'field': 'bounce_reason', 'label': 'سبب الارتداد', 'old': '—', 'new': bounce_reason or '—'},
            ],
        )

        alert_days = _get_cheque_alert_days_before()
        fresh = self.get_queryset().get(pk=cheque.pk)
        return Response(
            CustomerChequeSerializer(
                fresh,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    @action(detail=True, methods=['post'], url_path='manual-collection')
    def manual_collection(self, request, pk=None):
        """تحديث حالة ومبلغ وملاحظات التحصيل اليدوي لشيك مرتد (بدون التأثير على رصيد العميل)."""
        obj = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}

        valid_manual = {c[0] for c in CustomerCheque.MANUAL_STATUS_CHOICES}
        new_manual_status = str(data.get('manual_collection_status') or '').strip().lower()
        if new_manual_status and new_manual_status not in valid_manual:
            return Response(
                {'detail': 'حالة التحصيل اليدوي غير صالحة (pending / collected_manually / written_off).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            cheque = CustomerCheque.objects.select_for_update(of=('self',)).get(pk=obj.pk)

            if cheque.status != CustomerCheque.STATUS_BOUNCED:
                return Response(
                    {'detail': 'التحصيل اليدوي متاح فقط للشيكات المسجلة كمرتدة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            old_manual_label = cheque.get_manual_collection_status_display()
            old_amount = cheque.manual_collected_amount

            if new_manual_status:
                cheque.manual_collection_status = new_manual_status

            if 'manual_collected_amount' in data and str(data.get('manual_collected_amount') or '').strip() != '':
                parsed_amt, amt_err = _parse_non_negative_money(
                    data.get('manual_collected_amount'), 'المبلغ المحصّل يدوياً'
                )
                if amt_err:
                    return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)
                cheque_amount_dec = _quantize_money(Decimal(str(cheque.amount or '0.00')))
                if parsed_amt > cheque_amount_dec:
                    return Response(
                        {
                            'detail': (
                                f'المبلغ المحصّل يدوياً ({parsed_amt:.2f}) لا يمكن أن يتجاوز '
                                f'قيمة الشيك ({cheque_amount_dec:.2f}).'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                cheque.manual_collected_amount = parsed_amt
            elif (
                cheque.manual_collection_status == CustomerCheque.MANUAL_STATUS_COLLECTED
                and (cheque.manual_collected_amount or Decimal('0.00')) <= Decimal('0.00')
            ):
                cheque.manual_collected_amount = cheque.amount

            if 'manual_collected_date' in data:
                raw_mdate = str(data.get('manual_collected_date') or '').strip()
                if raw_mdate:
                    parsed_mdate = parse_date(_to_latin_digits(raw_mdate))
                    if parsed_mdate is None:
                        return Response(
                            {'detail': 'صيغة تاريخ التحصيل اليدوي غير صالحة (YYYY-MM-DD).'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    cheque.manual_collected_date = parsed_mdate
                else:
                    cheque.manual_collected_date = None
            elif (
                cheque.manual_collection_status == CustomerCheque.MANUAL_STATUS_COLLECTED
                and cheque.manual_collected_date is None
            ):
                cheque.manual_collected_date = date.today()

            if 'manual_collection_notes' in data:
                cheque.manual_collection_notes = str(data.get('manual_collection_notes') or '').strip()

            cheque.save(
                update_fields=[
                    'manual_collection_status',
                    'manual_collected_amount',
                    'manual_collected_date',
                    'manual_collection_notes',
                    'updated_at',
                ]
            )
            new_manual_label = cheque.get_manual_collection_status_display()

        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='update',
            target_name=f"شيك مرتد #{cheque.cheque_number} — {cheque.drawer_name}",
            details=(
                f"تحديث التحصيل اليدوي للشيك المرتد #{cheque.cheque_number}: "
                f"الحالة «{new_manual_label}»، المحصّل يدوياً {cheque.manual_collected_amount:.2f}"
            ),
            changes=[
                {'field': 'manual_collection_status', 'label': 'حالة التحصيل اليدوي', 'old': old_manual_label, 'new': new_manual_label},
                {'field': 'manual_collected_amount', 'label': 'المبلغ المحصّل يدوياً', 'old': f'{old_amount:.2f}', 'new': f'{cheque.manual_collected_amount:.2f}'},
            ],
        )

        alert_days = _get_cheque_alert_days_before()
        fresh = self.get_queryset().get(pk=cheque.pk)
        return Response(
            CustomerChequeSerializer(
                fresh,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data
        )

    @action(detail=False, methods=['get'], url_path='check-drawer')
    def check_drawer(self, request):
        """
        فحص فوري لصاحب الشيك (الساحب) بالاسم المطبّع عربياً:
        يفحص الشيكات المرتدة السابقة + القائمة التحذيرية اليدوية `BadChequeDrawer`.
        """
        raw_name = (request.query_params.get('name') or '').strip()
        normalized = normalize_arabic_drawer_name(raw_name)
        if not normalized:
            return Response({
                'drawer_name': raw_name,
                'drawer_name_normalized': '',
                'bounced_count': 0,
                'bounced_total_amount': 0.0,
                'last_bounced_date': '',
                'manual_warning': None,
                'has_warning': False,
                'is_high_risk': False,
            })

        bounced_agg = CustomerCheque.objects.filter(
            drawer_name_normalized=normalized,
            status=CustomerCheque.STATUS_BOUNCED,
        ).aggregate(
            c=Count('id'),
            total=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
            last_date=Max('bounced_date'),
        )
        bounced_count = int(bounced_agg.get('c') or 0)
        bounced_total = _quantize_money(Decimal(str(bounced_agg.get('total') or '0.00')))
        last_bounced = bounced_agg.get('last_date')

        manual_obj = BadChequeDrawer.objects.select_related('created_by').filter(
            drawer_name_normalized=normalized,
            is_active=True,
        ).first()
        manual_warning = (
            BadChequeDrawerSerializer(manual_obj, context={'request': request}).data
            if manual_obj is not None
            else None
        )

        has_warning = bool(bounced_count >= 1 or manual_warning is not None)
        is_high_risk = bool(bounced_count >= 2 or manual_warning is not None)

        return Response({
            'drawer_name': raw_name,
            'drawer_name_normalized': normalized,
            'bounced_count': bounced_count,
            'bounced_total_amount': float(bounced_total),
            'last_bounced_date': last_bounced.isoformat() if last_bounced else '',
            'manual_warning': manual_warning,
            'has_warning': has_warning,
            'is_high_risk': is_high_risk,
        })

    @action(detail=False, methods=['get', 'post', 'delete'], url_path='bad-drawers')
    def bad_drawers(self, request):
        """
        القائمة المجمّعة لأصحاب الشيكات السيئة:
        - GET: تجمع تلقائياً كل صاحب شيك ارتد له شيك أو أكثر + الأسماء المضافة يدوياً في BadChequeDrawer.
        - POST: إضافة (أو إعادة تفعيل) اسم للقائمة التحذيرية اليدوية.
        - DELETE: إزالة اسم يدوي (عبر ?id=<id> أو body.id).
        """
        if request.method == 'GET':
            merged = {}

            bounced_rows = (
                CustomerCheque.objects.filter(status=CustomerCheque.STATUS_BOUNCED)
                .values('drawer_name_normalized')
                .annotate(
                    bounced_count=Count('id'),
                    bounced_total_amount=Coalesce(Sum('amount'), Value(Decimal('0.00'))),
                    last_bounced_date=Max('bounced_date'),
                    latest_drawer_name=Max('drawer_name'),
                )
            )
            for row in bounced_rows:
                norm = row['drawer_name_normalized']
                if not norm:
                    continue
                b_count = int(row['bounced_count'] or 0)
                b_total = _quantize_money(Decimal(str(row['bounced_total_amount'] or '0.00')))
                last_dt = row['last_bounced_date']
                merged[norm] = {
                    'drawer_name': row['latest_drawer_name'] or norm,
                    'drawer_name_normalized': norm,
                    'bounced_count': b_count,
                    'bounced_total_amount': float(b_total),
                    'last_bounced_date': last_dt.isoformat() if last_dt else '',
                    'is_manual': False,
                    'manual_id': None,
                    'risk_note': '',
                    'manual_created_at': '',
                    'manual_created_by_name': '',
                    'has_warning': b_count >= 1,
                    'is_high_risk': b_count >= 2,
                }

            for manual in BadChequeDrawer.objects.select_related('created_by').filter(is_active=True):
                norm = manual.drawer_name_normalized
                created_by = manual.created_by
                created_by_name = (created_by.real_name or created_by.username) if created_by else 'النظام'
                created_display = (
                    timezone.localtime(manual.created_at).strftime('%Y-%m-%d %H:%M')
                    if manual.created_at
                    else ''
                )
                if norm in merged:
                    entry = merged[norm]
                    entry['is_manual'] = True
                    entry['manual_id'] = get_ext_id(manual)
                    entry['risk_note'] = manual.risk_note or ''
                    entry['manual_created_at'] = created_display
                    entry['manual_created_by_name'] = created_by_name
                    entry['has_warning'] = True
                    entry['is_high_risk'] = True
                else:
                    merged[norm] = {
                        'drawer_name': manual.drawer_name,
                        'drawer_name_normalized': norm,
                        'bounced_count': 0,
                        'bounced_total_amount': 0.0,
                        'last_bounced_date': '',
                        'is_manual': True,
                        'manual_id': get_ext_id(manual),
                        'risk_note': manual.risk_note or '',
                        'manual_created_at': created_display,
                        'manual_created_by_name': created_by_name,
                        'has_warning': True,
                        'is_high_risk': True,
                    }

            items = list(merged.values())
            items.sort(
                key=lambda x: (
                    0 if x['is_high_risk'] else 1,
                    -int(x['bounced_count']),
                    -float(x['bounced_total_amount']),
                    x['drawer_name'],
                )
            )
            return Response(items)

        if request.method == 'POST':
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)
            drawer_name = str(data.get('drawer_name') or '').strip()
            if not drawer_name:
                return Response(
                    {'detail': 'اسم صاحب الشيك مطلوب لإضافته إلى القائمة التحذيرية.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            risk_note = str(data.get('risk_note') or '').strip()
            norm = normalize_arabic_drawer_name(drawer_name)

            existing = BadChequeDrawer.objects.filter(drawer_name_normalized=norm).first()
            if existing is not None:
                existing.drawer_name = drawer_name[:255]
                existing.risk_note = risk_note
                existing.is_active = True
                existing.save()
                obj = existing
            else:
                obj = BadChequeDrawer.objects.create(
                    drawer_name=drawer_name[:255],
                    risk_note=risk_note,
                    is_active=True,
                    created_by=actor,
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=obj.drawer_name,
                details=f"إضافة اسم للقائمة التحذيرية لأصحاب الشيكات السيئة: {obj.drawer_name}"
                + (f" — {risk_note}" if risk_note else ''),
                changes=[
                    {'field': 'drawer_name', 'label': 'اسم صاحب الشيك', 'old': '—', 'new': obj.drawer_name},
                    {'field': 'risk_note', 'label': 'سبب التحذير', 'old': '—', 'new': risk_note or '—'},
                ],
            )
            return Response(
                BadChequeDrawerSerializer(obj, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )

        # DELETE via ?id=<id> or body.id
        target_id = (
            request.query_params.get('id')
            or (request.data.get('id') if isinstance(request.data, dict) else None)
            or ''
        )
        return self._remove_manual_bad_drawer(request, str(target_id).strip())

    def delete_bad_drawer(self, request, drawer_id=None):
        """إزالة اسم يدوي من قائمة التحذير عبر `DELETE /api/accounting/cheques/bad-drawers/<id>/`."""
        return self._remove_manual_bad_drawer(request, str(drawer_id or '').strip())

    def _remove_manual_bad_drawer(self, request, drawer_id: str):
        if not drawer_id:
            return Response(
                {'detail': 'معرف السجل التحذيري مطلوب للحذف.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        obj = resolve_by_id(BadChequeDrawer, drawer_id)
        if obj is None:
            return Response(
                {'detail': 'السجل التحذيري غير موجود.'},
                status=status.HTTP_404_NOT_FOUND,
            )
        name = obj.drawer_name
        obj.delete()
        set_audit_meta(
            request,
            section=ACCOUNTING_AUDIT_SECTION,
            action_type='delete',
            target_name=name,
            details=f"إزالة «{name}» من القائمة التحذيرية اليدوية لأصحاب الشيكات السيئة",
            changes=[
                {'field': 'drawer_name', 'label': 'اسم صاحب الشيك', 'old': name, 'new': 'تمت الإزالة'},
            ],
        )
        return Response({'detail': 'تمت إزالة الاسم من القائمة التحذيرية بنجاح.', 'deleted_id': drawer_id})

    @action(detail=False, methods=['get', 'patch'], url_path='alert-settings')
    def alert_settings(self, request):
        """
        قراءة وتعديل عدد أيام التنبيه قبل استحقاق الشيك (`cheque_alert_days_before` من 1 إلى 60 يوماً)،
        مع إرجاع عدد وقائمة الشيكات القريبة من الاستحقاق أو المتأخرة (`in_portfolio` و `deposited` فقط).
        """
        if request.method == 'PATCH':
            data = request.data if isinstance(request.data, dict) else {}
            raw_days = data.get('cheque_alert_days_before')
            if raw_days is None or str(raw_days).strip() == '':
                return Response(
                    {'detail': 'عدد أيام التنبيه (cheque_alert_days_before) مطلوب.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                parsed_days = int(_to_latin_digits(str(raw_days)).strip())
            except (TypeError, ValueError):
                return Response(
                    {'detail': 'عدد أيام التنبيه يجب أن يكون رقماً صحيحاً بين 1 و 60.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if parsed_days < 1 or parsed_days > 60:
                return Response(
                    {'detail': 'عدد أيام التنبيه يجب أن يكون بين 1 و 60 يوماً.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            settings_obj = GlobalSettings.get_solo()
            old_days = int(getattr(settings_obj, 'cheque_alert_days_before', 5) or 5)
            settings_obj.cheque_alert_days_before = parsed_days
            settings_obj.save(update_fields=['cheque_alert_days_before', 'updated_at'])

            if old_days != parsed_days:
                set_audit_meta(
                    request,
                    section=ACCOUNTING_AUDIT_SECTION,
                    action_type='update',
                    target_name='إعدادات تنبيه استحقاق الشيكات',
                    details=f"تعديل عدد أيام التنبيه قبل استحقاق الشيك من {old_days} إلى {parsed_days} يوم",
                    changes=[
                        {
                            'field': 'cheque_alert_days_before',
                            'label': 'أيام التنبيه قبل الاستحقاق',
                            'old': str(old_days),
                            'new': str(parsed_days),
                        }
                    ],
                )

        alert_days = _get_cheque_alert_days_before()
        today = date.today()
        cutoff = today + timedelta(days=alert_days)

        qs = self.get_queryset().filter(
            status__in=[
                CustomerCheque.STATUS_IN_PORTFOLIO,
                CustomerCheque.STATUS_DEPOSITED,
            ],
            due_date__lte=cutoff,
        )

        raw_season = (request.query_params.get('season_id') or '').strip()
        if raw_season and raw_season.lower() != 'all':
            season_obj = resolve_by_id(AccountingSeason, raw_season)
            if season_obj is not None:
                qs = qs.filter(season=season_obj)

        cheques_list = list(qs.order_by('due_date', '-created_at', '-id'))
        overdue_count = sum(1 for c in cheques_list if c.due_date and c.due_date < today)
        total_amount = _quantize_money(
            sum((Decimal(str(c.amount or '0.00')) for c in cheques_list), Decimal('0.00'))
        )

        return Response({
            'cheque_alert_days_before': alert_days,
            'due_soon_count': len(cheques_list),
            'overdue_count': overdue_count,
            'due_soon_total_amount': float(total_amount),
            'cheques': CustomerChequeSerializer(
                cheques_list,
                many=True,
                context={'request': request, 'cheque_alert_days_before': alert_days},
            ).data,
        })


def _compute_customer_season_balance(customer: Customer, season=None):
    """حساب مكونات رصيد العميل في موسم معين (أو كل المواسم إذا season is None)."""
    opening_balance = Decimal('0.00')
    if season is not None:
        ob = (
            CustomerSeasonOpeningBalance.objects.filter(season=season, customer=customer)
            .values_list('opening_balance', flat=True)
            .first()
        )
        opening_balance = _quantize_money(Decimal(str(ob or '0.00')))

    inv_qs = Invoice.objects.filter(customer=customer, status=Invoice.STATUS_ACTIVE)
    ret_qs = SalesReturnInvoice.objects.filter(
        customer=customer, status=SalesReturnInvoice.STATUS_ACTIVE
    )
    pay_qs = CustomerPayment.objects.filter(
        customer=customer, status=CustomerPayment.STATUS_ACTIVE
    )
    adj_qs = CustomerAdjustment.objects.filter(
        customer=customer, status=CustomerAdjustment.STATUS_ACTIVE
    )
    if season is not None:
        inv_qs = inv_qs.filter(season=season)
        ret_qs = ret_qs.filter(season=season)
        pay_qs = pay_qs.filter(season=season)
        adj_qs = adj_qs.filter(season=season)

    total_sales = _quantize_money(
        Decimal(str(inv_qs.aggregate(s=Sum('total_amount')).get('s') or '0.00'))
    )
    total_returns = _quantize_money(
        Decimal(str(ret_qs.aggregate(s=Sum('total_amount')).get('s') or '0.00'))
    )
    total_payments = _quantize_money(
        Decimal(str(pay_qs.aggregate(s=Sum('amount')).get('s') or '0.00'))
    )
    total_adjustments = _quantize_money(
        Decimal(str(adj_qs.aggregate(s=Sum('amount')).get('s') or '0.00'))
    )
    current_balance = _quantize_money(
        opening_balance + total_sales - total_returns - total_payments - total_adjustments
    )
    return {
        'opening_balance': opening_balance,
        'total_sales': total_sales,
        'total_returns': total_returns,
        'total_payments': total_payments,
        'total_adjustments': total_adjustments,
        'current_balance': current_balance,
    }


def _sanitize_adjustment_items_breakdown(raw_items):
    """
    تنظيف وتوحيد مصفوفة `items_breakdown` الخاصة بتفاصيل الموديلات وجرد مخزن العميل.
    يرجع: `(normalized_list, sum_base_amount_dec, sum_discount_dec, error_message)`
    """
    if raw_items in (None, ''):
        return [], Decimal('0.00'), Decimal('0.00'), None
    if not isinstance(raw_items, list):
        return [], Decimal('0.00'), Decimal('0.00'), 'حقل items_breakdown يجب أن يكون قائمة.'

    normalized = []
    sum_base = Decimal('0.00')
    sum_disc = Decimal('0.00')

    for idx, item in enumerate(raw_items, start=1):
        if not isinstance(item, dict):
            return [], Decimal('0.00'), Decimal('0.00'), f'بيانات السطر رقم {idx} في تفاصيل الموديلات غير صالحة.'

        model_id = str(item.get('model_id') or '').strip()
        model_code = _to_latin_digits(item.get('model_code') or '').strip()
        description = str(item.get('description') or '').strip()[:255]

        raw_qty = _to_latin_digits(item.get('quantity_pieces') if item.get('quantity_pieces') is not None else 0).strip()
        try:
            qty = int(Decimal(raw_qty or '0'))
        except (InvalidOperation, ValueError, TypeError):
            return [], Decimal('0.00'), Decimal('0.00'), f'الكمية في السطر رقم {idx} غير صالحة.'
        if qty < 0:
            return [], Decimal('0.00'), Decimal('0.00'), f'الكمية في السطر رقم {idx} لا يمكن أن تكون سالبة.'

        raw_price = _to_latin_digits(item.get('unit_price') if item.get('unit_price') is not None else 0).strip().replace(',', '')
        try:
            unit_price = _quantize_money(Decimal(raw_price or '0'))
            if not unit_price.is_finite() or unit_price < Decimal('0'):
                raise InvalidOperation
        except (InvalidOperation, ValueError, TypeError):
            return [], Decimal('0.00'), Decimal('0.00'), f'سعر القطعة في السطر رقم {idx} غير صالح.'

        orig_pct, err_orig = _parse_discount_percentage(
            item.get('original_discount_pct'), required=False
        )
        if err_orig:
            return [], Decimal('0.00'), Decimal('0.00'), f'نسبة الخصم الأصلية في السطر رقم {idx}: {err_orig}'

        applied_pct, err_app = _parse_discount_percentage(
            item.get('applied_discount_pct'), required=False
        )
        if err_app:
            return [], Decimal('0.00'), Decimal('0.00'), f'نسبة الخصم المطبّقة في السطر رقم {idx}: {err_app}'

        if applied_pct < Decimal('0.00') or applied_pct > Decimal('100.00'):
            return [], Decimal('0.00'), Decimal('0.00'), f'نسبة الخصم المطبّقة في السطر رقم {idx} يجب أن تكون بين 0 و 100.'

        gross = _quantize_money(Decimal(qty) * unit_price)
        # إعادة الحساب دائماً على السيرفر وعدم الثقة بقيمة line_discount_amount القادمة من المتصفح
        line_disc = _quantize_money(gross * applied_pct / Decimal('100'))
        if line_disc < Decimal('0.00') or line_disc > gross:
            return [], Decimal('0.00'), Decimal('0.00'), f'قيمة خصم السطر رقم {idx} غير صالحة ولا يمكن أن تتجاوز إجمالي السطر.'

        sum_base += gross
        sum_disc += line_disc
        normalized.append({
            'model_id': model_id,
            'model_code': model_code,
            'description': description,
            'quantity_pieces': qty,
            'unit_price': float(unit_price),
            'original_discount_pct': float(orig_pct),
            'applied_discount_pct': float(applied_pct),
            'line_discount_amount': float(line_disc),
        })

    return normalized, _quantize_money(sum_base), _quantize_money(sum_disc), None


def _compute_returns_allocation_by_invoice(customer: Customer, invoices, season=None):
    """
    حساب قيمة المرتجعات الفعّالة (`SalesReturnInvoice`) وتوزيعها بدقة على فواتير العميل
    لاستبعاد قيمة البضاعة المرتجعة من وعاء الخصم بأثر رجعي.
    يرجع قاموساً لكل `inv.pk`:
      {
        'returned_subtotal': Decimal,
        'eligible_subtotal': Decimal,
        'returned_discount': Decimal,
        'eligible_orig_discount': Decimal,
        'item_returned_qty': {invoice_item_pk: int},
        'item_returned_gross': {invoice_item_pk: Decimal},
      }
    """
    alloc = {}
    for inv in invoices:
        sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
        orig_disc = _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
        alloc[inv.pk] = {
            'returned_subtotal': Decimal('0.00'),
            'eligible_subtotal': sub,
            'returned_discount': Decimal('0.00'),
            'eligible_orig_discount': orig_disc,
            'item_returned_qty': {},
            'item_returned_gross': {},
        }
    if not invoices:
        return alloc

    ret_qs = SalesReturnInvoice.objects.filter(
        customer=customer,
        status=SalesReturnInvoice.STATUS_ACTIVE,
    ).prefetch_related('items')
    if season is not None:
        ret_qs = ret_qs.filter(season=season)
    active_returns = list(ret_qs)
    if not active_returns:
        return alloc

    # تجميع المرتجعات حسب الموديل (الكمية وإجمالي قبل الخصم)
    ret_by_model_qty = {}
    ret_by_model_gross = {}
    unmatched_return_gross = Decimal('0.00')
    for ret in active_returns:
        ret_items = list(ret.items.all())
        if ret_items:
            for rit in ret_items:
                m_pk = rit.model_item_id
                ret_by_model_qty[m_pk] = ret_by_model_qty.get(m_pk, 0) + int(rit.quantity_pieces or 0)
                ret_by_model_gross[m_pk] = _quantize_money(
                    ret_by_model_gross.get(m_pk, Decimal('0.00'))
                    + _quantize_money(Decimal(str(rit.line_total or '0.00')))
                )
        else:
            unmatched_return_gross = _quantize_money(
                unmatched_return_gross + _quantize_money(Decimal(str(ret.subtotal or '0.00')))
            )

    # توزيع مرتجعات كل موديل على بنود الفواتير التي تحتوي هذا الموديل (من الأحدث للأقدم)
    ordered_invs_desc = sorted(
        invoices,
        key=lambda i: (i.invoice_date or date.min, int(i.invoice_number or 0), i.pk),
        reverse=True,
    )
    model_to_inv_items = {}
    for inv in ordered_invs_desc:
        for it in inv.items.all():
            model_to_inv_items.setdefault(it.model_item_id, []).append((inv, it))

    for m_pk, remaining_gross in ret_by_model_gross.items():
        remaining_qty = ret_by_model_qty.get(m_pk, 0)
        matching_pairs = model_to_inv_items.get(m_pk, [])
        if not matching_pairs:
            # إن لم يوجد الموديل في بنود الفواتير المتاحة (مثلاً فاتورة اختبار بدون بنود)، يُجمع كـ fallback
            unmatched_return_gross = _quantize_money(unmatched_return_gross + remaining_gross)
            continue

        for inv, it in matching_pairs:
            if remaining_gross <= Decimal('0.00') and remaining_qty <= 0:
                break
            inv_sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
            inv_cap = max(Decimal('0.00'), inv_sub - alloc[inv.pk]['returned_subtotal'])
            if inv_cap <= Decimal('0.00'):
                continue

            item_gross = _quantize_money(Decimal(str(it.line_total or '0.00')))
            item_qty = int(it.quantity_pieces or 0)
            take_qty = min(item_qty, max(0, remaining_qty))
            take_gross = _quantize_money(min(item_gross, remaining_gross, inv_cap))
            if take_gross > Decimal('0.00') or take_qty > 0:
                alloc[inv.pk]['returned_subtotal'] = _quantize_money(
                    alloc[inv.pk]['returned_subtotal'] + take_gross
                )
                alloc[inv.pk]['item_returned_qty'][it.pk] = take_qty
                alloc[inv.pk]['item_returned_gross'][it.pk] = take_gross
                remaining_gross = _quantize_money(max(Decimal('0.00'), remaining_gross - take_gross))
                remaining_qty = max(0, remaining_qty - take_qty)

    # توزيع أي مرتجعات بلا بنود مطابقة على الفواتير التي لا تحتوي بنوداً (إن وُجدت) أو تناسبياً على المتبقي
    if unmatched_return_gross > Decimal('0.00'):
        itemless_invs = [inv for inv in ordered_invs_desc if len(list(inv.items.all())) == 0]
        target_pool = itemless_invs if itemless_invs else []
        for inv in target_pool:
            if unmatched_return_gross <= Decimal('0.00'):
                break
            inv_sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
            inv_cap = max(Decimal('0.00'), inv_sub - alloc[inv.pk]['returned_subtotal'])
            take_gross = _quantize_money(min(inv_cap, unmatched_return_gross))
            if take_gross > Decimal('0.00'):
                alloc[inv.pk]['returned_subtotal'] = _quantize_money(
                    alloc[inv.pk]['returned_subtotal'] + take_gross
                )
                unmatched_return_gross = _quantize_money(
                    max(Decimal('0.00'), unmatched_return_gross - take_gross)
                )

    for inv in invoices:
        sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
        orig_disc = _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
        orig_pct = _quantize_money(Decimal(str(inv.discount_percentage or '0.00')))
        ret_sub = _quantize_money(min(sub, alloc[inv.pk]['returned_subtotal']))
        elig_sub = _quantize_money(max(Decimal('0.00'), sub - ret_sub))
        if sub > Decimal('0.00') and ret_sub > Decimal('0.00'):
            ret_disc = _quantize_money(min(orig_disc, ret_sub * orig_pct / Decimal('100')))
        else:
            ret_disc = Decimal('0.00')
        elig_orig_disc = _quantize_money(max(Decimal('0.00'), orig_disc - ret_disc))
        alloc[inv.pk]['returned_subtotal'] = ret_sub
        alloc[inv.pk]['eligible_subtotal'] = elig_sub
        alloc[inv.pk]['returned_discount'] = ret_disc
        alloc[inv.pk]['eligible_orig_discount'] = elig_orig_disc

    return alloc


def _compute_prior_retroactive_discounts_by_invoice(invoices, returns_alloc=None):
    """
    حساب إجمالي الخصومات بأثر رجعي الفعّالة الممنوحة سابقاً لكل فاتورة عبر `related_invoices`
    بدقة Decimal لمنع تضاعف الخصم عند تكرار أو رفع الخصم بأثر رجعي على نفس الفواتير.
    يأخذ في الاعتبار ترتيب الإشعارات زمنياً (`created_at`, `id`) ويطرح ما وُزِّع من الإشعارات
    الأقدم عند حساب الأوزان التناسبية للإشعارات اللاحقة متعددة الفواتير.
    """
    inv_pks = [inv.pk for inv in invoices if getattr(inv, 'pk', None) is not None]
    prior_map = {pk: Decimal('0.00') for pk in inv_pks}
    if not inv_pks:
        return prior_map

    customer_ids = {inv.customer_id for inv in invoices if getattr(inv, 'customer_id', None) is not None}
    prior_adjs_qs = CustomerAdjustment.objects.filter(
        adjustment_type=CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT,
        status=CustomerAdjustment.STATUS_ACTIVE,
    )
    if customer_ids:
        prior_adjs_qs = prior_adjs_qs.filter(customer_id__in=customer_ids)
    else:
        prior_adjs_qs = prior_adjs_qs.filter(related_invoices__in=inv_pks).distinct()

    prior_adjs = list(
        prior_adjs_qs
        .prefetch_related('related_invoices')
        .order_by('created_at', 'id')
    )

    running_prior = {}

    for adj in prior_adjs:
        adj_amount = _quantize_money(Decimal(str(adj.amount or '0.00')))
        if adj_amount <= Decimal('0.00'):
            continue

        linked_invs = sorted(
            [
                inv for inv in adj.related_invoices.all()
                if inv.status == Invoice.STATUS_ACTIVE
            ],
            key=lambda i: (int(i.invoice_number or 0), i.pk),
        )
        if not linked_invs:
            continue

        if len(linked_invs) == 1:
            only_inv = linked_invs[0]
            running_prior[only_inv.pk] = _quantize_money(
                running_prior.get(only_inv.pk, Decimal('0.00')) + adj_amount
            )
            continue

        # حساب الأوزان التناسبية لكل فاتورة مرتبطة بالإشعار السابق مع طرح ما مُنح لها من إشعارات أقدم
        weights = []
        new_pct = (
            _quantize_money(Decimal(str(adj.new_discount_percentage)))
            if adj.new_discount_percentage is not None
            else None
        )
        if new_pct is not None:
            for inv in linked_invs:
                if returns_alloc and inv.pk in returns_alloc:
                    sub = returns_alloc[inv.pk]['eligible_subtotal']
                    orig_disc = returns_alloc[inv.pk]['eligible_orig_discount']
                else:
                    sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
                    orig_disc = _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
                already_given = _quantize_money(
                    orig_disc + running_prior.get(inv.pk, Decimal('0.00'))
                )
                expected_delta = max(
                    Decimal('0.00'),
                    _quantize_money(sub * new_pct / Decimal('100')) - already_given,
                )
                weights.append((inv.pk, expected_delta))

        total_weight = sum((w for _, w in weights), Decimal('0.00'))
        if total_weight <= Decimal('0.00'):
            weights = [
                (
                    inv.pk,
                    max(
                        Decimal('0.00'),
                        returns_alloc[inv.pk]['eligible_subtotal']
                        if (returns_alloc and inv.pk in returns_alloc)
                        else _quantize_money(Decimal(str(inv.subtotal or '0.00'))),
                    ),
                )
                for inv in linked_invs
            ]
            total_weight = sum((w for _, w in weights), Decimal('0.00'))

        if total_weight <= Decimal('0.00'):
            weights = [(inv.pk, Decimal('1.00')) for inv in linked_invs]
            total_weight = Decimal(len(linked_invs))

        # توزيع adj_amount بدقة Decimal مع إسناد أي فرق تقريب (0.01) لآخر فاتورة ذات وزن موجب
        positive_indices = [i for i, (_, w) in enumerate(weights) if w > Decimal('0.00')]
        last_pos_idx = positive_indices[-1] if positive_indices else len(weights) - 1
        allocated = Decimal('0.00')
        for idx, (inv_pk, weight) in enumerate(weights):
            if weight <= Decimal('0.00'):
                share = Decimal('0.00')
            elif idx == last_pos_idx:
                share = _quantize_money(adj_amount - allocated)
            else:
                share = _quantize_money(adj_amount * weight / total_weight)
                allocated += share
            running_prior[inv_pk] = _quantize_money(
                running_prior.get(inv_pk, Decimal('0.00')) + share
            )

    for pk in inv_pks:
        prior_map[pk] = running_prior.get(pk, Decimal('0.00'))
    return prior_map


def _resolve_customer_invoices(customer: Customer, raw_invoice_ids, season=None):
    """حل قائمة معرفات الفواتير والتحقق من تبعيتها للعميل وأنها فعّالة."""
    if raw_invoice_ids in (None, ''):
        return [], None
    if not isinstance(raw_invoice_ids, list):
        return [], 'حقل invoice_ids يجب أن يكون قائمة بمعرفات الفواتير.'

    invoices = []
    seen_pks = set()
    for raw_id in raw_invoice_ids:
        if raw_id in (None, ''):
            continue
        inv = resolve_by_id(Invoice, raw_id)
        if inv is None:
            return [], f'الفاتورة ({raw_id}) غير موجودة.'
        if inv.customer_id != customer.pk:
            return [], f'الفاتورة رقم #{inv.invoice_number} لا تتبع هذا العميل.'
        if inv.status != Invoice.STATUS_ACTIVE:
            return [], f'الفاتورة رقم #{inv.invoice_number} ملغاة ولا يمكن شمولها في تسوية.'
        if season is not None and inv.season_id != season.pk:
            return [], f'الفاتورة رقم #{inv.invoice_number} لا تتبع الموسم المحدد.'
        if inv.pk not in seen_pks:
            seen_pks.add(inv.pk)
            invoices.append(inv)
    return invoices, None


class CustomerAdjustmentViewSet(BasePermViewSet):
    """
    قسم الخصومات والتسويات (`/api/accounting/adjustments/`):
    - `GET / POST /api/accounting/adjustments/`: عرض وإنشاء إشعارات الخصم والتسويات (تسلسلي يبدأ من 7001).
    - `POST /api/accounting/adjustments/<id>/cancel/`: إلغاء إشعار داخل موسم مفتوح (بصلاحية الإلغاء).
    - `POST /api/accounting/adjustments/simulate-discount/`: حاسبة محاكاة (What-If) للقراءة فقط دون تعديل DB.
    - `POST /api/accounting/adjustments/apply-discount/`: تطبيق تغيير الخصم (على الجديد فقط أو إشعار بأثر رجعي).
    - `GET /api/accounting/adjustments/customer-history/?customer_id=<id>`: تاريخ العيديات والتسويات عبر جميع المواسم.
    - `GET /api/accounting/adjustments/customer-purchased-models/?customer_id=<id>&season_id=<id>`: موديلات العميل في الموسم لجرد كسر الموسم.
    - `GET /api/accounting/adjustments/customers/?season_id=<id>`: قائمة العملاء النشطين بالرصيد ونسبة الخصم.
    """

    queryset = CustomerAdjustment.objects.select_related(
        'season', 'customer', 'created_by', 'cancelled_by'
    ).prefetch_related('related_invoices')
    serializer_class = CustomerAdjustmentSerializer
    permission_classes = [CanAccessAccountingCustomers]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'إشعار خصم وتسوية'
    http_method_names = ['get', 'post', 'head', 'options']

    def get_permissions(self):
        action_name = getattr(self, 'action', None)
        if action_name == 'cancel':
            return [CanCancelAccountingInvoice()]
        return [CanAccessAccountingCustomers()]

    @action(detail=False, methods=['get'], url_path='customers')
    def customers_options(self, request):
        """قائمة العملاء النشطين مع نسبة الخصم والرصيد الحالي للموسم المختار لشاشة الخصومات والتسويات."""
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        dec_field = DecimalField(max_digits=14, decimal_places=2)
        inv_filter = {'customer': OuterRef('pk'), 'status': Invoice.STATUS_ACTIVE}
        ret_filter = {'customer': OuterRef('pk'), 'status': SalesReturnInvoice.STATUS_ACTIVE}
        pay_filter = {'customer': OuterRef('pk'), 'status': CustomerPayment.STATUS_ACTIVE}
        adj_filter = {'customer': OuterRef('pk'), 'status': CustomerAdjustment.STATUS_ACTIVE}
        if season is not None:
            inv_filter['season'] = season
            ret_filter['season'] = season
            pay_filter['season'] = season
            adj_filter['season'] = season

        opening_balance_sq = (
            CustomerSeasonOpeningBalance.objects.filter(
                customer=OuterRef('pk'), season=season
            )
            .values('opening_balance')[:1]
            if season is not None
            else CustomerSeasonOpeningBalance.objects.none().values('opening_balance')[:1]
        )
        active_invoices_count_sq = (
            Invoice.objects.filter(**inv_filter)
            .values('customer')
            .annotate(c=Count('id'))
            .values('c')[:1]
        )
        active_sales_sq = (
            Invoice.objects.filter(**inv_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_returns_sq = (
            SalesReturnInvoice.objects.filter(**ret_filter)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_payments_sq = (
            CustomerPayment.objects.filter(**pay_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )
        active_adjustments_sq = (
            CustomerAdjustment.objects.filter(**adj_filter)
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )

        qs = (
            Customer.objects.filter(is_active=True)
            .annotate(
                opening_balance_ann=Coalesce(
                    Subquery(opening_balance_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                invoices_count_ann=Coalesce(Subquery(active_invoices_count_sq), Value(0)),
                total_sales_ann=Coalesce(
                    Subquery(active_sales_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_returns_ann=Coalesce(
                    Subquery(active_returns_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_payments_ann=Coalesce(
                    Subquery(active_payments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
                total_adjustments_ann=Coalesce(
                    Subquery(active_adjustments_sq, output_field=dec_field),
                    Value(Decimal('0.00')),
                    output_field=dec_field,
                ),
            )
            .annotate(
                current_balance_ann=ExpressionWrapper(
                    F('opening_balance_ann')
                    + F('total_sales_ann')
                    - F('total_returns_ann')
                    - F('total_payments_ann')
                    - F('total_adjustments_ann'),
                    output_field=dec_field,
                ),
            )
            .order_by('name', 'id')
        )

        return Response([
            {
                'id': get_ext_id(c),
                'db_id': c.pk,
                'name': c.name,
                'phone': c.phone or '',
                'discount_percentage': float(_quantize_money(Decimal(str(c.discount_percentage or '0.00')))),
                'invoices_count': int(c.invoices_count_ann or 0),
                'total_sales': float(_quantize_money(Decimal(str(c.total_sales_ann or '0.00')))),
                'total_adjustments': float(_quantize_money(Decimal(str(c.total_adjustments_ann or '0.00')))),
                'current_balance': float(_quantize_money(Decimal(str(c.current_balance_ann or '0.00')))),
            }
            for c in qs
        ])

    def list(self, request, *args, **kwargs):
        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        qs = self.get_queryset()
        if season is not None:
            qs = qs.filter(season=season)

        params = request.query_params
        customer_filter = (params.get('customer_id') or params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(customer=cust_obj)
            else:
                qs = qs.filter(customer__name__icontains=customer_filter)

        adj_type = (params.get('adjustment_type') or '').strip().lower()
        valid_types = {t[0] for t in CustomerAdjustment.TYPE_CHOICES}
        if adj_type in valid_types:
            qs = qs.filter(adjustment_type=adj_type)

        status_filter = (params.get('status') or '').strip().lower()
        if status_filter in (CustomerAdjustment.STATUS_ACTIVE, CustomerAdjustment.STATUS_CANCELLED):
            qs = qs.filter(status=status_filter)

        date_from = parse_date(_to_latin_digits((params.get('date_from') or '').strip()))
        if date_from:
            qs = qs.filter(adjustment_date__gte=date_from)
        date_to = parse_date(_to_latin_digits((params.get('date_to') or '').strip()))
        if date_to:
            qs = qs.filter(adjustment_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(customer__name__icontains=search)
                | Q(notes__icontains=search)
                | Q(cancel_reason__icontains=search)
            )
            if latin_q.isdigit():
                q_filter |= Q(adjustment_number=int(latin_q))
            qs = qs.filter(q_filter)

        qs = qs.order_by('-adjustment_date', '-adjustment_number', '-id')
        serializer = CustomerAdjustmentSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            customer_key = data.get('customer_id') or data.get('customer')
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار عميل صالح لتسجيل إشعار التسوية.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            adj_type = str(
                data.get('adjustment_type') or CustomerAdjustment.TYPE_OTHER_CREDIT
            ).strip().lower()
            valid_types = {t[0] for t in CustomerAdjustment.TYPE_CHOICES}
            if adj_type not in valid_types:
                return Response(
                    {'detail': 'نوع التسوية غير صالح.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            raw_date = str(data.get('adjustment_date') or '').strip()
            if raw_date:
                adj_date = parse_date(_to_latin_digits(raw_date))
                if adj_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الإشعار غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                adj_date = date.today()

            items_breakdown, items_base_dec, items_disc_dec, items_err = (
                _sanitize_adjustment_items_breakdown(data.get('items_breakdown'))
            )
            if items_err:
                return Response({'detail': items_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_amount = data.get('amount')
            if len(items_breakdown) > 0:
                if items_disc_dec <= Decimal('0.00'):
                    return Response(
                        {'detail': 'إجمالي الخصم المحسوب من تفاصيل الموديلات يجب أن يكون أكبر من صفر.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if raw_amount not in (None, ''):
                    client_amount_dec, amt_err = _parse_positive_money(
                        raw_amount, 'مبلغ الخصم / التسوية'
                    )
                    if amt_err:
                        return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)
                    if abs(client_amount_dec - items_disc_dec) > Decimal('0.05'):
                        return Response(
                            {
                                'detail': (
                                    f'مبلغ الخصم المرسل ({client_amount_dec:.2f}) لا يتطابق مع '
                                    f'مجموع تفاصيل الموديلات المحسوب على السيرفر ({items_disc_dec:.2f}).'
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                amount_dec = items_disc_dec
            elif raw_amount not in (None, ''):
                amount_dec, amt_err = _parse_positive_money(raw_amount, 'مبلغ الخصم / التسوية')
                if amt_err:
                    return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)
            else:
                return Response(
                    {'detail': 'مبلغ الخصم / التسوية مطلوب ويجب أن يكون أكبر من صفر.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            old_pct = None
            if data.get('old_discount_percentage') not in (None, ''):
                old_pct, err_old = _parse_discount_percentage(
                    data.get('old_discount_percentage'), required=False
                )
                if err_old:
                    return Response({'detail': err_old}, status=status.HTTP_400_BAD_REQUEST)

            new_pct = None
            if data.get('new_discount_percentage') not in (None, ''):
                new_pct, err_new = _parse_discount_percentage(
                    data.get('new_discount_percentage'), required=False
                )
                if err_new:
                    return Response({'detail': err_new}, status=status.HTTP_400_BAD_REQUEST)

            raw_base = data.get('base_amount')
            if len(items_breakdown) > 0:
                base_dec = items_base_dec
            elif raw_base not in (None, ''):
                cleaned_base = _to_latin_digits(raw_base).strip().replace(',', '')
                try:
                    base_dec = _quantize_money(Decimal(cleaned_base))
                    if not base_dec.is_finite() or base_dec < Decimal('0.00'):
                        raise InvalidOperation
                except (InvalidOperation, ValueError, TypeError):
                    return Response(
                        {'detail': 'المبلغ الأساسي غير صالح.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                base_dec = items_base_dec

            raw_inv_ids = (
                data.get('related_invoice_ids')
                if 'related_invoice_ids' in data
                else data.get('invoice_ids')
            )
            related_invoices, inv_err = _resolve_customer_invoices(
                customer, raw_inv_ids, season=target_season
            )
            if inv_err:
                return Response({'detail': inv_err}, status=status.HTTP_400_BAD_REQUEST)

            notes = str(data.get('notes') or '').strip()

            with transaction.atomic():
                GlobalSettings.objects.select_for_update(of=('self',)).get(
                    pk=GlobalSettings.get_solo().pk
                )
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                Customer.objects.select_for_update(of=('self',)).get(pk=customer.pk)

                latest_adj = (
                    CustomerAdjustment.objects.select_for_update(of=('self',))
                    .order_by('-adjustment_number')
                    .first()
                )
                if (
                    latest_adj is None
                    or int(latest_adj.adjustment_number) < CUSTOMER_ADJUSTMENT_START_NUMBER
                ):
                    next_num = CUSTOMER_ADJUSTMENT_START_NUMBER
                else:
                    next_num = int(latest_adj.adjustment_number) + 1

                adjustment = CustomerAdjustment.objects.create(
                    adjustment_number=next_num,
                    season=locked_season,
                    customer=customer,
                    adjustment_type=adj_type,
                    adjustment_date=adj_date,
                    amount=amount_dec,
                    old_discount_percentage=old_pct,
                    new_discount_percentage=new_pct,
                    base_amount=base_dec,
                    items_breakdown=items_breakdown,
                    status=CustomerAdjustment.STATUS_ACTIVE,
                    notes=notes,
                    created_by=actor,
                )
                if related_invoices:
                    adjustment.related_invoices.set(related_invoices)

            type_label = adjustment.get_adjustment_type_display()
            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"إشعار تسوية #{adjustment.adjustment_number} — {customer.name}",
                details=(
                    f"إصدار {type_label} رقم #{adjustment.adjustment_number} للعميل {customer.name} "
                    f"بمبلغ {adjustment.amount:.2f} في موسم {locked_season.name}"
                    + (f" — {notes}" if notes else '')
                ),
                changes=[
                    {'field': 'adjustment_number', 'label': 'رقم الإشعار', 'old': '—', 'new': str(adjustment.adjustment_number)},
                    {'field': 'customer', 'label': 'العميل', 'old': '—', 'new': customer.name},
                    {'field': 'adjustment_type', 'label': 'نوع التسوية', 'old': '—', 'new': type_label},
                    {'field': 'amount', 'label': 'مبلغ التسوية', 'old': '—', 'new': f'{adjustment.amount:.2f}'},
                ],
            )

            fresh = self.get_queryset().get(pk=adjustment.pk)
            return Response(
                CustomerAdjustmentSerializer(fresh, context={'request': request}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerAdjustmentViewSet.create (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        """إلغاء إشعار خصم أو تسوية داخل موسم مفتوح (بصلاحية الإلغاء)."""
        try:
            obj = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)
            cancel_reason = str(
                data.get('cancel_reason') or data.get('reason') or ''
            ).strip()

            with transaction.atomic():
                adj = (
                    CustomerAdjustment.objects.select_for_update(of=('self',))
                    .select_related('customer', 'season')
                    .get(pk=obj.pk)
                )
                if adj.status == CustomerAdjustment.STATUS_CANCELLED:
                    return Response(
                        {'detail': f'إشعار التسوية رقم #{adj.adjustment_number} ملغي بالفعل.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=adj.season_id
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                adj.status = CustomerAdjustment.STATUS_CANCELLED
                adj.cancelled_at = timezone.now()
                adj.cancelled_by = actor
                adj.cancel_reason = cancel_reason
                adj.save(
                    update_fields=['status', 'cancelled_at', 'cancelled_by', 'cancel_reason']
                )

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='status_change',
                target_name=f"إشعار تسوية #{adj.adjustment_number} — {adj.customer.name}",
                details=(
                    f"إلغاء {adj.get_adjustment_type_display()} رقم #{adj.adjustment_number} "
                    f"للعميل {adj.customer.name} بمبلغ {adj.amount:.2f}"
                    + (f" — السبب: {cancel_reason}" if cancel_reason else '')
                ),
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'فعّال', 'new': 'ملغي'},
                    {'field': 'amount', 'label': 'مبلغ التسوية', 'old': f'{adj.amount:.2f}', 'new': 'ملغي'},
                    {'field': 'cancel_reason', 'label': 'سبب الإلغاء', 'old': '—', 'new': cancel_reason or '—'},
                ],
            )

            fresh = self.get_queryset().get(pk=adj.pk)
            return Response(
                CustomerAdjustmentSerializer(fresh, context={'request': request}).data
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerAdjustmentViewSet.cancel (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise

    @action(detail=False, methods=['post'], url_path='simulate-discount')
    def simulate_discount(self, request):
        """
        حاسبة محاكاة الخصم (What-If) — للمعاينة فقط ولا تجري أي تعديل على قاعدة البيانات.
        تستقبل: `customer_id`, `season_id` (اختياري), `test_percentages` (مثل [5, 10, 15]),
        واختيارياً `invoice_ids`.
        """
        data = request.data if isinstance(request.data, dict) else {}
        customer_key = data.get('customer_id') or data.get('customer')
        customer = resolve_by_id(Customer, customer_key)
        if customer is None:
            return Response(
                {'detail': 'يرجى اختيار عميل صالح لإجراء المحاكاة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_season = str(data.get('season_id') or '').strip()
        if not raw_season:
            season = _get_current_season()
        elif raw_season.lower() == 'all':
            season = None
        else:
            season = resolve_by_id(AccountingSeason, raw_season)
            if season is None:
                return Response(
                    {'detail': 'الموسم المالي المحدد غير موجود.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        raw_pcts = data.get('test_percentages')
        if raw_pcts is None and data.get('new_discount_percentage') is not None:
            raw_pcts = [data.get('new_discount_percentage')]
        elif raw_pcts is None and data.get('test_percentage') is not None:
            raw_pcts = [data.get('test_percentage')]

        if not isinstance(raw_pcts, list) or len(raw_pcts) == 0:
            return Response(
                {'detail': 'يرجى إدخال نسبة خصم تجريبية واحدة على الأقل (test_percentages).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        parsed_pcts = []
        seen_pcts = set()
        for raw_p in raw_pcts:
            pct, err = _parse_discount_percentage(raw_p, required=True)
            if err:
                return Response({'detail': err}, status=status.HTTP_400_BAD_REQUEST)
            if pct not in seen_pcts:
                seen_pcts.add(pct)
                parsed_pcts.append(pct)

        inv_qs = (
            Invoice.objects.filter(customer=customer, status=Invoice.STATUS_ACTIVE)
            .prefetch_related('items', 'items__model_item')
            .order_by('invoice_date', 'invoice_number', 'id')
        )
        if season is not None:
            inv_qs = inv_qs.filter(season=season)

        all_season_invoices = list(inv_qs)

        raw_invoice_ids = data.get('invoice_ids')
        if raw_invoice_ids is not None and len(raw_invoice_ids) > 0:
            selected_invoices, inv_err = _resolve_customer_invoices(
                customer, raw_invoice_ids, season=season
            )
            if inv_err:
                return Response({'detail': inv_err}, status=status.HTTP_400_BAD_REQUEST)
            selected_pks = {inv.pk for inv in selected_invoices}
            scoped_invoices = [inv for inv in all_season_invoices if inv.pk in selected_pks]
        else:
            scoped_invoices = all_season_invoices
            selected_pks = {inv.pk for inv in all_season_invoices}

        balance_info = _compute_customer_season_balance(customer, season=season)
        returns_alloc = _compute_returns_allocation_by_invoice(
            customer, all_season_invoices, season=season
        )
        prior_retro_map = _compute_prior_retroactive_discounts_by_invoice(
            all_season_invoices, returns_alloc=returns_alloc
        )

        scope_subtotal = Decimal('0.00')
        scope_returns_subtotal = Decimal('0.00')
        scope_eligible_subtotal = Decimal('0.00')
        scope_current_discount = Decimal('0.00')
        scope_prior_retro_discount = Decimal('0.00')
        scope_current_net = Decimal('0.00')
        scope_total_pieces = 0

        models_agg = {}
        for inv in scoped_invoices:
            sub = _quantize_money(Decimal(str(inv.subtotal or '0.00')))
            r_info = returns_alloc.get(inv.pk)
            ret_sub = r_info['returned_subtotal'] if r_info else Decimal('0.00')
            elig_sub = r_info['eligible_subtotal'] if r_info else sub
            elig_orig_disc = (
                r_info['eligible_orig_discount']
                if r_info
                else _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
            )
            prior_retro = prior_retro_map.get(inv.pk, Decimal('0.00'))
            effective_disc = _quantize_money(elig_orig_disc + prior_retro)
            effective_net = _quantize_money(elig_sub - effective_disc)

            scope_subtotal += sub
            scope_returns_subtotal += ret_sub
            scope_eligible_subtotal += elig_sub
            scope_prior_retro_discount += prior_retro
            scope_current_discount += effective_disc
            scope_current_net += effective_net
            scope_total_pieces += int(inv.total_pieces_count or 0)

            inv_disc_pct = (
                _quantize_money((effective_disc / elig_sub) * Decimal('100'))
                if elig_sub > Decimal('0.00')
                else _quantize_money(Decimal(str(inv.discount_percentage or '0.00')))
            )
            for item in inv.items.all():
                m_pk = item.model_item_id
                entry = models_agg.get(m_pk)
                if entry is None:
                    entry = {
                        'model_id': get_ext_id(item.model_item) if item.model_item_id else '',
                        'model_code': item.model_code or '',
                        'description': item.description or '',
                        'quantity_pieces': 0,
                        'gross_total': Decimal('0.00'),
                        'weighted_discount_num': Decimal('0.00'),
                        'latest_unit_price': _quantize_money(Decimal(str(item.unit_price or '0.00'))),
                        'invoice_numbers': [],
                    }
                    models_agg[m_pk] = entry
                qty = int(item.quantity_pieces or 0)
                line_total = _quantize_money(Decimal(str(item.line_total or '0.00')))
                entry['quantity_pieces'] += qty
                entry['gross_total'] += line_total
                entry['weighted_discount_num'] += line_total * inv_disc_pct
                entry['latest_unit_price'] = _quantize_money(Decimal(str(item.unit_price or '0.00')))
                if int(inv.invoice_number) not in entry['invoice_numbers']:
                    entry['invoice_numbers'].append(int(inv.invoice_number))

        scope_subtotal = _quantize_money(scope_subtotal)
        scope_returns_subtotal = _quantize_money(scope_returns_subtotal)
        scope_eligible_subtotal = _quantize_money(scope_eligible_subtotal)
        scope_prior_retro_discount = _quantize_money(scope_prior_retro_discount)
        scope_current_discount = _quantize_money(scope_current_discount)
        scope_current_net = _quantize_money(scope_current_net)
        effective_current_pct = (
            _quantize_money((scope_current_discount / scope_eligible_subtotal) * Decimal('100'))
            if scope_eligible_subtotal > Decimal('0.00')
            else _quantize_money(Decimal(str(customer.discount_percentage or '0.00')))
        )

        comparisons = []
        for test_pct in parsed_pcts:
            proposed_discount_total = Decimal('0.00')
            proposed_net_total = Decimal('0.00')
            positive_diff_total = Decimal('0.00')
            raw_diff_total = Decimal('0.00')
            has_positive_inv = False

            for inv in scoped_invoices:
                r_info = returns_alloc.get(inv.pk)
                elig_sub = (
                    r_info['eligible_subtotal']
                    if r_info
                    else _quantize_money(Decimal(str(inv.subtotal or '0.00')))
                )
                elig_orig_disc = (
                    r_info['eligible_orig_discount']
                    if r_info
                    else _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
                )
                prior_retro = prior_retro_map.get(inv.pk, Decimal('0.00'))
                eff_disc = _quantize_money(elig_orig_disc + prior_retro)
                p_disc = _quantize_money(elig_sub * test_pct / Decimal('100'))
                inv_diff = _quantize_money(p_disc - eff_disc)
                raw_diff_total += inv_diff
                if inv_diff > Decimal('0.00'):
                    has_positive_inv = True
                    positive_diff_total += inv_diff
                    proposed_discount_total += p_disc
                    proposed_net_total += _quantize_money(elig_sub - p_disc)
                else:
                    # الفاتورة التي خصمها الفعلي أعلى من أو يساوي النسبة المقترحة تبقى كما هي في الأثر الرجعي
                    proposed_discount_total += eff_disc
                    proposed_net_total += _quantize_money(elig_sub - eff_disc)

            if has_positive_inv:
                discount_diff = _quantize_money(positive_diff_total)
            else:
                # جميع الفواتير خصمها الحالي >= النسبة التجريبية (محاكاة مقارنة فقط)
                proposed_discount_total = Decimal('0.00')
                proposed_net_total = Decimal('0.00')
                for inv in scoped_invoices:
                    r_info = returns_alloc.get(inv.pk)
                    elig_sub = (
                        r_info['eligible_subtotal']
                        if r_info
                        else _quantize_money(Decimal(str(inv.subtotal or '0.00')))
                    )
                    p_disc = _quantize_money(elig_sub * test_pct / Decimal('100'))
                    proposed_discount_total += p_disc
                    proposed_net_total += _quantize_money(elig_sub - p_disc)
                discount_diff = _quantize_money(raw_diff_total)

            proposed_discount_total = _quantize_money(proposed_discount_total)
            proposed_net_total = _quantize_money(proposed_net_total)
            projected_balance = _quantize_money(balance_info['current_balance'] - discount_diff)

            comparisons.append({
                'test_percentage': float(test_pct),
                'base_subtotal': float(scope_eligible_subtotal),
                'gross_subtotal': float(scope_subtotal),
                'total_returns_subtotal': float(scope_returns_subtotal),
                'net_eligible_subtotal': float(scope_eligible_subtotal),
                'current_discount_amount': float(scope_current_discount),
                'prior_retroactive_discount': float(scope_prior_retro_discount),
                'proposed_discount_amount': float(proposed_discount_total),
                'discount_difference': float(discount_diff),
                'current_net_total': float(scope_current_net),
                'proposed_net_total': float(proposed_net_total),
                'current_balance': float(balance_info['current_balance']),
                'projected_balance': float(projected_balance),
            })

        invoices_payload = []
        for inv in all_season_invoices:
            prior_retro = prior_retro_map.get(inv.pk, Decimal('0.00'))
            r_info = returns_alloc.get(inv.pk)
            ret_sub = r_info['returned_subtotal'] if r_info else Decimal('0.00')
            elig_sub = (
                r_info['eligible_subtotal']
                if r_info
                else _quantize_money(Decimal(str(inv.subtotal or '0.00')))
            )
            invoices_payload.append({
                'id': get_ext_id(inv),
                'db_id': inv.pk,
                'invoice_number': int(inv.invoice_number),
                'invoice_date': inv.invoice_date.isoformat() if inv.invoice_date else '',
                'subtotal': float(_quantize_money(Decimal(str(inv.subtotal or '0.00')))),
                'returned_subtotal': float(ret_sub),
                'eligible_subtotal': float(elig_sub),
                'discount_percentage': float(_quantize_money(Decimal(str(inv.discount_percentage or '0.00')))),
                'discount_amount': float(_quantize_money(Decimal(str(inv.discount_amount or '0.00')))),
                'prior_retroactive_discount': float(prior_retro),
                'total_amount': float(_quantize_money(Decimal(str(inv.total_amount or '0.00')))),
                'total_pieces_count': int(inv.total_pieces_count or 0),
                'is_selected': inv.pk in selected_pks,
                'items': [
                    {
                        'model_id': get_ext_id(it.model_item) if it.model_item_id else '',
                        'model_code': it.model_code or '',
                        'description': it.description or '',
                        'quantity_pieces': int(it.quantity_pieces or 0),
                        'unit_price': float(_quantize_money(Decimal(str(it.unit_price or '0.00')))),
                        'line_total': float(_quantize_money(Decimal(str(it.line_total or '0.00')))),
                    }
                    for it in inv.items.all()
                ],
            })

        models_summary = []
        for entry in sorted(models_agg.values(), key=lambda x: x['model_code']):
            qty = entry['quantity_pieces']
            gross = _quantize_money(entry['gross_total'])
            avg_price = _quantize_money(gross / Decimal(qty)) if qty > 0 else entry['latest_unit_price']
            orig_pct = (
                _quantize_money(entry['weighted_discount_num'] / gross)
                if gross > Decimal('0.00')
                else Decimal('0.00')
            )
            models_summary.append({
                'model_id': entry['model_id'],
                'model_code': entry['model_code'],
                'description': entry['description'],
                'quantity_pieces': qty,
                'unit_price': float(avg_price),
                'gross_total': float(gross),
                'original_discount_pct': float(orig_pct),
                'invoice_numbers': sorted(entry['invoice_numbers']),
            })

        return Response({
            'customer': {
                'id': get_ext_id(customer),
                'db_id': customer.pk,
                'name': customer.name,
                'phone': customer.phone or '',
                'discount_percentage': float(_quantize_money(Decimal(str(customer.discount_percentage or '0.00')))),
            },
            'season': (
                {
                    'id': get_ext_id(season),
                    'db_id': season.pk,
                    'name': season.name,
                    'status': season.status,
                    'is_current': bool(season.is_current),
                }
                if season is not None
                else None
            ),
            'total_returns_subtotal': float(scope_returns_subtotal),
            'net_eligible_subtotal': float(scope_eligible_subtotal),
            'current_summary': {
                'opening_balance': float(balance_info['opening_balance']),
                'total_sales': float(balance_info['total_sales']),
                'total_returns': float(balance_info['total_returns']),
                'total_payments': float(balance_info['total_payments']),
                'total_adjustments': float(balance_info['total_adjustments']),
                'current_balance': float(balance_info['current_balance']),
            },
            'scope_summary': {
                'invoices_count': len(scoped_invoices),
                'total_invoices_in_season': len(all_season_invoices),
                'total_pieces': scope_total_pieces,
                'subtotal': float(scope_subtotal),
                'total_returns_subtotal': float(scope_returns_subtotal),
                'net_eligible_subtotal': float(scope_eligible_subtotal),
                'current_discount_amount': float(scope_current_discount),
                'current_net_total': float(scope_current_net),
                'effective_current_discount_pct': float(effective_current_pct),
            },
            'invoices': invoices_payload,
            'models_summary': models_summary,
            'comparisons': comparisons,
        })

    @action(detail=False, methods=['post'], url_path='apply-discount')
    def apply_discount(self, request):
        """
        تطبيق تغيير نسبة الخصم للعميل:
        - `scope = 'future_only'`: يحدّث `customer.discount_percentage` فقط دون تعديل الفواتير القديمة أو إصدار إشعار.
        - `scope = 'retroactive_credit_note'`: يُبقي الفواتير القديمة سليمة تماماً دون أي تعديل،
          ويُصدر إشعار `CustomerAdjustment` من نوع `retroactive_discount` مرتبطاً بـ `related_invoices`
          و`items_breakdown` (ويحدّث نسبة العميل الافتراضية إذا طُلب `update_customer_default=True`).
        """
        try:
            data = request.data if isinstance(request.data, dict) else {}
            actor = safe_actor_profile(request)

            customer_key = data.get('customer_id') or data.get('customer')
            customer = resolve_by_id(Customer, customer_key)
            if customer is None:
                return Response(
                    {'detail': 'يرجى اختيار عميل صالح.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            new_pct, pct_err = _parse_discount_percentage(
                data.get('new_discount_percentage'), required=True
            )
            if pct_err:
                return Response({'detail': pct_err}, status=status.HTTP_400_BAD_REQUEST)

            scope = str(data.get('scope') or '').strip().lower()
            if scope not in ('future_only', 'retroactive_credit_note'):
                return Response(
                    {'detail': 'حقل scope يجب أن يكون future_only أو retroactive_credit_note.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            notes = str(data.get('notes') or '').strip()

            if scope == 'future_only':
                with transaction.atomic():
                    locked_cust = Customer.objects.select_for_update(of=('self',)).get(
                        pk=customer.pk
                    )
                    old_pct = _quantize_money(
                        Decimal(str(locked_cust.discount_percentage or '0.00'))
                    )
                    locked_cust.discount_percentage = new_pct
                    locked_cust.save(update_fields=['discount_percentage', 'updated_at'])

                set_audit_meta(
                    request,
                    section=ACCOUNTING_AUDIT_SECTION,
                    action_type='update',
                    target_name=locked_cust.name,
                    details=(
                        f"تحديث نسبة الخصم الافتراضية للعميل {locked_cust.name} "
                        f"للفواتير الجديدة فقط من {float(old_pct):g}% إلى {float(new_pct):g}%"
                        + (f" — {notes}" if notes else '')
                    ),
                    changes=[
                        {
                            'field': 'discount_percentage',
                            'label': 'نسبة الخصم % (للفواتير الجديدة فقط)',
                            'old': f'{float(old_pct):g}%',
                            'new': f'{float(new_pct):g}%',
                        }
                    ],
                )
                return Response({
                    'scope': 'future_only',
                    'old_discount_percentage': float(old_pct),
                    'new_discount_percentage': float(new_pct),
                    'updated_customer_default': True,
                    'customer': CustomerSerializer(
                        locked_cust, context={'request': request}
                    ).data,
                    'adjustment': None,
                })

            # scope == 'retroactive_credit_note'
            target_season, season_err = _resolve_write_season(data)
            if season_err:
                return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

            raw_date = str(data.get('adjustment_date') or '').strip()
            if raw_date:
                adj_date = parse_date(_to_latin_digits(raw_date))
                if adj_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ الإشعار غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                adj_date = date.today()

            update_customer_default = parse_bool_flag(
                data.get('update_customer_default'), default=True
            )

            raw_inv_ids = (
                data.get('invoice_ids')
                if 'invoice_ids' in data
                else data.get('related_invoice_ids')
            )
            if raw_inv_ids is not None and len(raw_inv_ids) > 0:
                target_invoices, inv_err = _resolve_customer_invoices(
                    customer, raw_inv_ids, season=target_season
                )
                if inv_err:
                    return Response({'detail': inv_err}, status=status.HTTP_400_BAD_REQUEST)
                target_invoices = list(
                    Invoice.objects.filter(pk__in=[inv.pk for inv in target_invoices])
                    .prefetch_related('items', 'items__model_item')
                    .order_by('invoice_number', 'id')
                )
            else:
                target_invoices = list(
                    Invoice.objects.filter(
                        customer=customer,
                        season=target_season,
                        status=Invoice.STATUS_ACTIVE,
                    )
                    .prefetch_related('items', 'items__model_item')
                    .order_by('invoice_number', 'id')
                )

            has_explicit_breakdown = (
                isinstance(data.get('items_breakdown'), list)
                and len(data.get('items_breakdown')) > 0
            )
            client_override_amount = None
            if data.get('amount') not in (None, ''):
                client_override_amount, amt_err = _parse_positive_money(
                    data.get('amount'), 'مبلغ إشعار الخصم'
                )
                if amt_err:
                    return Response({'detail': amt_err}, status=status.HTTP_400_BAD_REQUEST)

            with transaction.atomic():
                GlobalSettings.objects.select_for_update(of=('self',)).get(
                    pk=GlobalSettings.get_solo().pk
                )
                locked_season = AccountingSeason.objects.select_for_update(of=('self',)).get(
                    pk=target_season.pk
                )
                if locked_season.status == AccountingSeason.STATUS_CLOSED:
                    return Response(
                        {'detail': CLOSED_SEASON_ERROR_MESSAGE},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                locked_cust = Customer.objects.select_for_update(of=('self',)).get(
                    pk=customer.pk
                )
                old_pct = _quantize_money(
                    Decimal(str(locked_cust.discount_percentage or '0.00'))
                )

                applied_invoices = target_invoices
                if has_explicit_breakdown:
                    items_breakdown, base_dec, breakdown_disc_dec, b_err = (
                        _sanitize_adjustment_items_breakdown(data.get('items_breakdown'))
                    )
                    if b_err:
                        return Response({'detail': b_err}, status=status.HTTP_400_BAD_REQUEST)
                    computed_credit = breakdown_disc_dec
                else:
                    if not target_invoices:
                        return Response(
                            {'detail': 'لا توجد فواتير فعّالة لهذا العميل في الموسم المختار لإصدار إشعار خصم بأثر رجعي.'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    all_season_invs_for_returns = list(
                        Invoice.objects.filter(
                            customer=locked_cust,
                            season=locked_season,
                            status=Invoice.STATUS_ACTIVE,
                        )
                        .prefetch_related('items', 'items__model_item')
                        .order_by('invoice_number', 'id')
                    )
                    returns_alloc = _compute_returns_allocation_by_invoice(
                        locked_cust, all_season_invs_for_returns, season=locked_season
                    )
                    prior_retro_map = _compute_prior_retroactive_discounts_by_invoice(
                        target_invoices, returns_alloc=returns_alloc
                    )
                    base_dec = Decimal('0.00')
                    computed_credit = Decimal('0.00')
                    items_breakdown = []
                    applied_invoices = []

                    for inv in target_invoices:
                        r_info = returns_alloc.get(inv.pk)
                        elig_sub = (
                            r_info['eligible_subtotal']
                            if r_info
                            else _quantize_money(Decimal(str(inv.subtotal or '0.00')))
                        )
                        elig_orig_disc = (
                            r_info['eligible_orig_discount']
                            if r_info
                            else _quantize_money(Decimal(str(inv.discount_amount or '0.00')))
                        )
                        prior_retro_amt = prior_retro_map.get(inv.pk, Decimal('0.00'))
                        effective_existing_disc = _quantize_money(elig_orig_disc + prior_retro_amt)
                        effective_existing_pct = (
                            _quantize_money((effective_existing_disc / elig_sub) * Decimal('100'))
                            if elig_sub > Decimal('0.00')
                            else _quantize_money(Decimal(str(inv.discount_percentage or '0.00')))
                        )
                        proposed_disc_amt = _quantize_money(elig_sub * new_pct / Decimal('100'))
                        inv_diff = _quantize_money(proposed_disc_amt - effective_existing_disc)

                        # تجاهل أي فاتورة لا ينتج عنها فرق خصم موجب (نسبتها الفعلية >= النسبة الجديدة أو مُرتجعة بالكامل)
                        if elig_sub <= Decimal('0.00') or inv_diff <= Decimal('0.00'):
                            continue

                        applied_invoices.append(inv)
                        base_dec += elig_sub
                        computed_credit += inv_diff

                        pct_delta = _quantize_money(new_pct - effective_existing_pct)
                        item_ret_qty_map = r_info['item_returned_qty'] if r_info else {}
                        item_ret_gross_map = r_info['item_returned_gross'] if r_info else {}
                        for it in inv.items.all():
                            ret_q = int(item_ret_qty_map.get(it.pk, 0))
                            ret_g = item_ret_gross_map.get(it.pk, Decimal('0.00'))
                            elig_qty = max(0, int(it.quantity_pieces or 0) - ret_q)
                            line_gross = _quantize_money(
                                max(Decimal('0.00'), _quantize_money(Decimal(str(it.line_total or '0.00'))) - ret_g)
                            )
                            if elig_qty <= 0 and line_gross <= Decimal('0.00'):
                                continue
                            line_diff = _quantize_money(line_gross * pct_delta / Decimal('100'))
                            items_breakdown.append({
                                'model_id': get_ext_id(it.model_item) if it.model_item_id else '',
                                'model_code': it.model_code or '',
                                'description': it.description or '',
                                'quantity_pieces': elig_qty,
                                'unit_price': float(_quantize_money(Decimal(str(it.unit_price or '0.00')))),
                                'original_discount_pct': float(effective_existing_pct),
                                'applied_discount_pct': float(new_pct),
                                'line_discount_amount': float(line_diff),
                            })
                    base_dec = _quantize_money(base_dec)
                    computed_credit = _quantize_money(computed_credit)

                if computed_credit <= Decimal('0.00'):
                    return Response(
                        {
                            'detail': (
                                'لا ينتج عن النسبة المقترحة فرق خصم موجب لصالح العميل مقارنة بالخصم المطبّق فعلياً على الفواتير (بعد استبعاد المرتجعات وإشعارات الخصم السابقة).'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if client_override_amount is not None:
                    if abs(client_override_amount - computed_credit) > Decimal('0.05'):
                        return Response(
                            {
                                'detail': (
                                    f'مبلغ إشعار الخصم المرسل ({client_override_amount:.2f}) لا يتطابق مع '
                                    f'فرق الخصم المحسوب على السيرفر ({computed_credit:.2f}).'
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                credit_amount = computed_credit

                latest_adj = (
                    CustomerAdjustment.objects.select_for_update(of=('self',))
                    .order_by('-adjustment_number')
                    .first()
                )
                if (
                    latest_adj is None
                    or int(latest_adj.adjustment_number) < CUSTOMER_ADJUSTMENT_START_NUMBER
                ):
                    next_num = CUSTOMER_ADJUSTMENT_START_NUMBER
                else:
                    next_num = int(latest_adj.adjustment_number) + 1

                adjustment = CustomerAdjustment.objects.create(
                    adjustment_number=next_num,
                    season=locked_season,
                    customer=locked_cust,
                    adjustment_type=CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT,
                    adjustment_date=adj_date,
                    amount=credit_amount,
                    old_discount_percentage=old_pct,
                    new_discount_percentage=new_pct,
                    base_amount=base_dec,
                    items_breakdown=items_breakdown,
                    status=CustomerAdjustment.STATUS_ACTIVE,
                    notes=notes,
                    created_by=actor,
                )
                if applied_invoices:
                    adjustment.related_invoices.set(applied_invoices)

                if update_customer_default:
                    locked_cust.discount_percentage = new_pct
                    locked_cust.save(update_fields=['discount_percentage', 'updated_at'])

            set_audit_meta(
                request,
                section=ACCOUNTING_AUDIT_SECTION,
                action_type='create',
                target_name=f"إشعار خصم بأثر رجعي #{adjustment.adjustment_number} — {locked_cust.name}",
                details=(
                    f"إصدار إشعار خصم بأثر رجعي رقم #{adjustment.adjustment_number} للعميل {locked_cust.name} "
                    f"من {float(old_pct):g}% إلى {float(new_pct):g}% بمبلغ {adjustment.amount:.2f} "
                    f"(شمل {len(applied_invoices)} فاتورة دون تعديلها)"
                    + (" + تحديث نسبة العميل الافتراضية" if update_customer_default else "")
                ),
                changes=[
                    {'field': 'adjustment_number', 'label': 'رقم الإشعار', 'old': '—', 'new': str(adjustment.adjustment_number)},
                    {'field': 'old_discount_percentage', 'label': 'الخصم القديم %', 'old': '—', 'new': f'{float(old_pct):g}%'},
                    {'field': 'new_discount_percentage', 'label': 'الخصم الجديد %', 'old': '—', 'new': f'{float(new_pct):g}%'},
                    {'field': 'amount', 'label': 'قيمة الإشعار', 'old': '—', 'new': f'{adjustment.amount:.2f}'},
                ],
            )

            fresh_adj = self.get_queryset().get(pk=adjustment.pk)
            return Response(
                {
                    'scope': 'retroactive_credit_note',
                    'old_discount_percentage': float(old_pct),
                    'new_discount_percentage': float(new_pct),
                    'updated_customer_default': bool(update_customer_default),
                    'customer': CustomerSerializer(
                        locked_cust, context={'request': request, 'season': locked_season}
                    ).data,
                    'adjustment': CustomerAdjustmentSerializer(
                        fresh_adj, context={'request': request}
                    ).data,
                },
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in CustomerAdjustmentViewSet.apply_discount (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=False, methods=['get'], url_path='customer-history')
    def customer_history(self, request):
        """
        تاريخ العيديات وكسر الموسم وإشعارات الخصم لنفس العميل عبر جميع المواسم السابقة والحالية مجمّعاً بالموسم.
        """
        customer_key = (
            request.query_params.get('customer_id')
            or request.query_params.get('customer')
            or ''
        ).strip()
        customer = resolve_by_id(Customer, customer_key)
        if customer is None:
            return Response(
                {'detail': 'يرجى تحديد عميل صالح للاستعلام عن سجل تسوياته.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        adjustments = list(
            CustomerAdjustment.objects.filter(
                customer=customer, status=CustomerAdjustment.STATUS_ACTIVE
            )
            .select_related('season', 'customer', 'created_by', 'cancelled_by')
            .prefetch_related('related_invoices')
            .order_by('-season__start_date', '-season__id', '-adjustment_date', '-adjustment_number')
        )

        seasons_map = {}
        seasons_order = []
        totals_by_type = {
            CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT: Decimal('0.00'),
            CustomerAdjustment.TYPE_CLEARANCE_BREAK: Decimal('0.00'),
            CustomerAdjustment.TYPE_EID_BONUS: Decimal('0.00'),
            CustomerAdjustment.TYPE_OTHER_CREDIT: Decimal('0.00'),
        }
        total_all = Decimal('0.00')

        serialized_list = CustomerAdjustmentSerializer(
            adjustments, many=True, context={'request': request}
        ).data

        for adj, adj_data in zip(adjustments, serialized_list):
            season = adj.season
            s_pk = season.pk
            if s_pk not in seasons_map:
                seasons_order.append(s_pk)
                seasons_map[s_pk] = {
                    'season_id': get_ext_id(season),
                    'season_db_id': season.pk,
                    'season_name': season.name,
                    'season_status': season.status,
                    'season_status_label': season.get_status_display(),
                    'is_current': bool(season.is_current),
                    'start_date': season.start_date.isoformat() if season.start_date else '',
                    'end_date': season.end_date.isoformat() if season.end_date else '',
                    'total_amount': Decimal('0.00'),
                    'total_retroactive_discount': Decimal('0.00'),
                    'total_clearance_break': Decimal('0.00'),
                    'total_eid_bonus': Decimal('0.00'),
                    'total_other_credit': Decimal('0.00'),
                    'count': 0,
                    'eid_bonuses': [],
                    'adjustments': [],
                }

            bucket = seasons_map[s_pk]
            amt = _quantize_money(Decimal(str(adj.amount or '0.00')))
            total_all += amt
            bucket['total_amount'] += amt
            bucket['count'] += 1
            bucket['adjustments'].append(adj_data)

            if adj.adjustment_type == CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT:
                bucket['total_retroactive_discount'] += amt
                totals_by_type[CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT] += amt
            elif adj.adjustment_type == CustomerAdjustment.TYPE_CLEARANCE_BREAK:
                bucket['total_clearance_break'] += amt
                totals_by_type[CustomerAdjustment.TYPE_CLEARANCE_BREAK] += amt
            elif adj.adjustment_type == CustomerAdjustment.TYPE_EID_BONUS:
                bucket['total_eid_bonus'] += amt
                totals_by_type[CustomerAdjustment.TYPE_EID_BONUS] += amt
                bucket['eid_bonuses'].append(adj_data)
            else:
                bucket['total_other_credit'] += amt
                totals_by_type[CustomerAdjustment.TYPE_OTHER_CREDIT] += amt

        seasons_payload = []
        eid_bonuses_by_season = []
        for s_pk in seasons_order:
            b = seasons_map[s_pk]
            seasons_payload.append({
                'season_id': b['season_id'],
                'season_db_id': b['season_db_id'],
                'season_name': b['season_name'],
                'season_status': b['season_status'],
                'season_status_label': b['season_status_label'],
                'is_current': b['is_current'],
                'start_date': b['start_date'],
                'end_date': b['end_date'],
                'total_amount': float(_quantize_money(b['total_amount'])),
                'total_retroactive_discount': float(_quantize_money(b['total_retroactive_discount'])),
                'total_clearance_break': float(_quantize_money(b['total_clearance_break'])),
                'total_eid_bonus': float(_quantize_money(b['total_eid_bonus'])),
                'total_other_credit': float(_quantize_money(b['total_other_credit'])),
                'count': b['count'],
                'adjustments': b['adjustments'],
            })
            if b['eid_bonuses']:
                eid_bonuses_by_season.append({
                    'season_id': b['season_id'],
                    'season_db_id': b['season_db_id'],
                    'season_name': b['season_name'],
                    'season_status': b['season_status'],
                    'is_current': b['is_current'],
                    'start_date': b['start_date'],
                    'end_date': b['end_date'],
                    'total_amount': float(_quantize_money(b['total_eid_bonus'])),
                    'count': len(b['eid_bonuses']),
                    'items': b['eid_bonuses'],
                })

        return Response({
            'customer': {
                'id': get_ext_id(customer),
                'db_id': customer.pk,
                'name': customer.name,
                'phone': customer.phone or '',
                'discount_percentage': float(_quantize_money(Decimal(str(customer.discount_percentage or '0.00')))),
            },
            'totals': {
                'total_all': float(_quantize_money(total_all)),
                'total_retroactive_discount': float(_quantize_money(totals_by_type[CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT])),
                'total_clearance_break': float(_quantize_money(totals_by_type[CustomerAdjustment.TYPE_CLEARANCE_BREAK])),
                'total_eid_bonus': float(_quantize_money(totals_by_type[CustomerAdjustment.TYPE_EID_BONUS])),
                'total_other_credit': float(_quantize_money(totals_by_type[CustomerAdjustment.TYPE_OTHER_CREDIT])),
                'count': len(adjustments),
            },
            'eid_bonuses_by_season': eid_bonuses_by_season,
            'seasons': seasons_payload,
        })

    @action(detail=False, methods=['get'], url_path='customer-purchased-models')
    def customer_purchased_models(self, request):
        """
        إرجاع الموديلات التي اشتراها العميل في الموسم (الكمية، السعر، نسبة الخصم الأصلية، الفواتير)
        لتسهيل تعبئة جرد «كسر الموسم» بضغطة واحدة.
        """
        customer_key = (
            request.query_params.get('customer_id')
            or request.query_params.get('customer')
            or ''
        ).strip()
        customer = resolve_by_id(Customer, customer_key)
        if customer is None:
            return Response(
                {'detail': 'يرجى تحديد عميل صالح للاستعلام عن موديلاته المشتراة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        season, season_err = _resolve_filter_season(request)
        if season_err:
            return Response({'detail': season_err}, status=status.HTTP_400_BAD_REQUEST)

        inv_items_qs = InvoiceItem.objects.select_related(
            'invoice', 'model_item'
        ).filter(
            invoice__customer=customer,
            invoice__status=Invoice.STATUS_ACTIVE,
        )
        ret_items_qs = SalesReturnItem.objects.select_related(
            'sales_return'
        ).filter(
            sales_return__customer=customer,
            sales_return__status=SalesReturnInvoice.STATUS_ACTIVE,
        )
        if season is not None:
            inv_items_qs = inv_items_qs.filter(invoice__season=season)
            ret_items_qs = ret_items_qs.filter(sales_return__season=season)

        returned_by_model = {}
        for row in (
            ret_items_qs.values('model_item_id')
            .annotate(total_ret=Coalesce(Sum('quantity_pieces'), Value(0)))
        ):
            returned_by_model[row['model_item_id']] = int(row['total_ret'] or 0)

        models_map = {}
        for item in inv_items_qs.order_by('invoice__invoice_date', 'invoice__invoice_number', 'id'):
            m_pk = item.model_item_id
            inv = item.invoice
            qty = int(item.quantity_pieces or 0)
            unit_price = _quantize_money(Decimal(str(item.unit_price or '0.00')))
            line_total = _quantize_money(Decimal(str(item.line_total or '0.00')))
            inv_disc_pct = _quantize_money(Decimal(str(inv.discount_percentage or '0.00')))

            entry = models_map.get(m_pk)
            if entry is None:
                entry = {
                    'model_id': get_ext_id(item.model_item) if item.model_item_id else '',
                    'model_db_id': m_pk,
                    'model_code': item.model_code or '',
                    'description': item.description or '',
                    'purchased_pieces': 0,
                    'gross_total': Decimal('0.00'),
                    'weighted_disc_num': Decimal('0.00'),
                    'latest_unit_price': unit_price,
                    'latest_discount_pct': inv_disc_pct,
                    'invoice_ids': [],
                    'invoice_numbers': [],
                }
                models_map[m_pk] = entry

            entry['purchased_pieces'] += qty
            entry['gross_total'] += line_total
            entry['weighted_disc_num'] += line_total * inv_disc_pct
            entry['latest_unit_price'] = unit_price
            entry['latest_discount_pct'] = inv_disc_pct
            if item.description:
                entry['description'] = item.description

            inv_ext_id = get_ext_id(inv)
            if inv_ext_id not in entry['invoice_ids']:
                entry['invoice_ids'].append(inv_ext_id)
            inv_num = int(inv.invoice_number)
            if inv_num not in entry['invoice_numbers']:
                entry['invoice_numbers'].append(inv_num)

        result_models = []
        for m_pk, entry in sorted(models_map.items(), key=lambda pair: pair[1]['model_code']):
            purchased = entry['purchased_pieces']
            returned = returned_by_model.get(m_pk, 0)
            net_purchased = max(0, purchased - returned)
            gross = _quantize_money(entry['gross_total'])
            unit_price = (
                _quantize_money(gross / Decimal(purchased))
                if purchased > 0
                else entry['latest_unit_price']
            )
            orig_disc_pct = (
                _quantize_money(entry['weighted_disc_num'] / gross)
                if gross > Decimal('0.00')
                else entry['latest_discount_pct']
            )
            result_models.append({
                'model_id': entry['model_id'],
                'model_db_id': entry['model_db_id'],
                'model_code': entry['model_code'],
                'description': entry['description'],
                'purchased_pieces': purchased,
                'returned_pieces': returned,
                'net_purchased_pieces': net_purchased,
                'unit_price': float(unit_price),
                'original_discount_pct': float(orig_disc_pct),
                'gross_total': float(gross),
                'invoice_ids': entry['invoice_ids'],
                'invoice_numbers': sorted(entry['invoice_numbers']),
            })

        return Response({
            'customer': {
                'id': get_ext_id(customer),
                'db_id': customer.pk,
                'name': customer.name,
                'phone': customer.phone or '',
                'discount_percentage': float(_quantize_money(Decimal(str(customer.discount_percentage or '0.00')))),
            },
            'season': (
                {
                    'id': get_ext_id(season),
                    'db_id': season.pk,
                    'name': season.name,
                    'status': season.status,
                    'is_current': bool(season.is_current),
                }
                if season is not None
                else None
            ),
            'models': result_models,
        })
