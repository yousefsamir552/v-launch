"""
نقاط نهاية قسم الحسابات المعزول (المرحلة الثانية):
- CustomerViewSet: /api/accounting/customers/ (إدارة حسابات العملاء ونسب الخصم)
- InvoiceViewSet: /api/accounting/invoices/ (الفواتير التسلسلية، بحث موديل المخزن التام،
  خصم ذري من FinishedGoodsStock، وإلغاء الفاتورة مع إرجاع المخزون التام).
"""
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import logging

from django.db import transaction
from django.db.models import Count, DecimalField, Max, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from .audit_utils import ACCOUNTING_AUDIT_SECTION
from .views_common import (
    BasePermViewSet,
    CanAccessAccountingCustomers,
    CanAccessAccountingInvoices,
    CanCancelAccountingInvoice,
    Customer,
    CustomerSerializer,
    FactoryBrand,
    FinishedGoodsStock,
    INVOICE_START_NUMBER,
    Invoice,
    InvoiceItem,
    InvoiceSerializer,
    ModelItem,
    _safe_actor_user,
    default_model_description,
    get_ext_id,
    parse_bool_flag,
    resolve_by_id,
    set_audit_meta,
)

logger = logging.getLogger(__name__)


_ARABIC_DIGITS_MAP = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')
_TWO_PLACES = Decimal('0.01')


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


class CustomerViewSet(BasePermViewSet):
    """
    حسابات العملاء (`/api/accounting/customers/`):
    - `GET`, `POST`, `PATCH` محمية بصلاحية `accounting_customers`.
    - ترجع `invoices_count` و `total_invoiced_amount` للفواتير الفعّالة فقط.
    - تسجّل كل عملية في `AuditLog` بقسم `section='accounting'`.
    """

    serializer_class = CustomerSerializer
    permission_classes = [CanAccessAccountingCustomers]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'عميل'
    http_method_names = ['get', 'post', 'patch', 'put', 'head', 'options']

    def get_queryset(self):
        return (
            Customer.objects.select_related('created_by')
            .annotate(
                invoices_count_ann=Count(
                    'invoices',
                    filter=Q(invoices__status=Invoice.STATUS_ACTIVE),
                    distinct=True,
                ),
                total_invoiced_amount_ann=Coalesce(
                    Sum(
                        'invoices__total_amount',
                        filter=Q(invoices__status=Invoice.STATUS_ACTIVE),
                    ),
                    Value(Decimal('0.00')),
                    output_field=DecimalField(max_digits=14, decimal_places=2),
                ),
            )
        )

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()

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
            'discount_desc': ('-discount_percentage', '-total_invoiced_amount_ann', '-id'),
            'discount_asc': ('discount_percentage', '-total_invoiced_amount_ann', '-id'),
            'newest': ('-created_at', '-id'),
            'oldest': ('created_at', 'id'),
            'name_asc': ('name', '-id'),
            'name_desc': ('-name', '-id'),
        }
        qs = qs.order_by(*sort_map.get(sort, sort_map['total_desc']))

        serializer = CustomerSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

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
        'customer', 'factory', 'created_by', 'cancelled_by'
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
        qs = self.get_queryset()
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
                    Invoice.objects.select_for_update()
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

                qty_by_model = {}
                for item in invoice.items.all():
                    qty_by_model[item.model_item_id] = (
                        qty_by_model.get(item.model_item_id, 0) + int(item.quantity_pieces or 0)
                    )

                if qty_by_model:
                    locked_stocks = {
                        s.model_id: s
                        for s in FinishedGoodsStock.objects.select_for_update()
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
