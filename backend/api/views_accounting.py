"""
نقاط نهاية قسم الحسابات المعزول (المرحلة الثانية + الدفعات والمرتجعات):
- CustomerViewSet: /api/accounting/customers/ (إدارة حسابات العملاء ونسب الخصم والأرصدة وكشف الحساب)
- CustomerPaymentViewSet: /api/accounting/payments/ (دفعات وتحصيلات العملاء وإلغاؤها)
- InvoiceViewSet: /api/accounting/invoices/ (الفواتير التسلسلية، بحث موديل المخزن التام،
  خصم ذري من FinishedGoodsStock، وإلغاء الفاتورة مع إرجاع المخزون التام).
- SalesReturnInvoiceViewSet: /api/accounting/returns/ (فواتير مرتجع المبيعات التسلسلية بدءاً من 2001،
  التحقق الصارم من مشتريات العميل، إرجاع ذري لمخزن الإنتاج التام، وإلغاء المرتجع).
"""
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import logging

from django.db import transaction
from django.db.models import (
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Max,
    OuterRef,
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
    BasePermViewSet,
    CUSTOMER_PAYMENT_START_NUMBER,
    CanAccessAccountingCustomers,
    CanAccessAccountingInvoices,
    CanCancelAccountingInvoice,
    Customer,
    CustomerPayment,
    CustomerPaymentSerializer,
    CustomerSerializer,
    FactoryBrand,
    FinishedGoodsStock,
    GlobalSettings,
    INVOICE_START_NUMBER,
    Invoice,
    InvoiceItem,
    InvoiceSerializer,
    ModelItem,
    SALES_RETURN_START_NUMBER,
    SalesReturnInvoice,
    SalesReturnInvoiceSerializer,
    SalesReturnItem,
    _safe_actor_user,
    default_model_description,
    get_ext_id,
    is_sudo_profile,
    parse_bool_flag,
    resolve_by_id,
    resolve_request_user_profile,
    safe_actor_profile,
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

    def get_queryset(self):
        dec_field = DecimalField(max_digits=14, decimal_places=2)

        active_invoices_count_sq = (
            Invoice.objects.filter(customer=OuterRef('pk'), status=Invoice.STATUS_ACTIVE)
            .values('customer')
            .annotate(c=Count('id'))
            .values('c')[:1]
        )
        active_sales_sq = (
            Invoice.objects.filter(customer=OuterRef('pk'), status=Invoice.STATUS_ACTIVE)
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_returns_sq = (
            SalesReturnInvoice.objects.filter(
                customer=OuterRef('pk'), status=SalesReturnInvoice.STATUS_ACTIVE
            )
            .values('customer')
            .annotate(s=Sum('total_amount'))
            .values('s')[:1]
        )
        active_payments_sq = (
            CustomerPayment.objects.filter(
                customer=OuterRef('pk'), status=CustomerPayment.STATUS_ACTIVE
            )
            .values('customer')
            .annotate(s=Sum('amount'))
            .values('s')[:1]
        )

        return (
            Customer.objects.select_related('created_by')
            .annotate(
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
            )
            .annotate(
                total_invoiced_amount_ann=F('total_sales_ann'),
                current_balance_ann=ExpressionWrapper(
                    F('total_sales_ann') - F('total_returns_ann') - F('total_payments_ann'),
                    output_field=dec_field,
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

        serializer = CustomerSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=True, methods=['get'], url_path='statement')
    def statement(self, request, pk=None):
        """
        كشف حساب العميل (`GET /api/accounting/customers/<id>/statement/`):
        يجمع فواتير البيع الفعّالة (مدين +) وفواتير المرتجع الفعّالة (دائن -) والدفعات الفعّالة (دائن -)
        مرتبة زمنياً مع حساب الرصيد التراكمي (running_balance) بدقة Decimal.
        """
        customer = self.get_object()

        active_invoices = list(
            Invoice.objects.filter(customer=customer, status=Invoice.STATUS_ACTIVE)
            .select_related('factory', 'created_by')
            .order_by('invoice_date', 'created_at', 'id')
        )
        active_returns = list(
            SalesReturnInvoice.objects.filter(
                customer=customer, status=SalesReturnInvoice.STATUS_ACTIVE
            )
            .select_related('factory', 'created_by')
            .order_by('return_date', 'created_at', 'id')
        )
        all_payments = list(
            CustomerPayment.objects.filter(customer=customer)
            .select_related('created_by', 'cancelled_by')
            .order_by('-payment_number', '-id')
        )
        active_payments = [
            p for p in all_payments if p.status == CustomerPayment.STATUS_ACTIVE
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
            credit = _quantize_money(Decimal(str(pay.amount or '0.00')))
            method_label = pay.get_payment_method_display()
            parts = [method_label]
            if pay.reference_number:
                parts.append(f"مرجع: {pay.reference_number}")
            if pay.payment_method == CustomerPayment.METHOD_CHEQUE and pay.cheque_due_date:
                parts.append(f"استحقاق: {pay.cheque_due_date.isoformat()}")
            if pay.notes:
                parts.append(pay.notes)
            raw_events.append({
                '_sort_key': (pay.payment_date, pay.created_at, 2, pay.pk),
                '_debit_dec': Decimal('0.00'),
                '_credit_dec': credit,
                'id': get_ext_id(pay),
                'entry_type': 'payment',
                'entry_type_label': 'دفعة / تحصيل',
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
                'debit': 0.0,
                'credit': float(credit),
            })

        raw_events.sort(key=lambda ev: ev['_sort_key'])

        running_balance = Decimal('0.00')
        total_sales = Decimal('0.00')
        total_returns = Decimal('0.00')
        total_payments = Decimal('0.00')
        entries = []

        for ev in raw_events:
            debit_dec = ev.pop('_debit_dec')
            credit_dec = ev.pop('_credit_dec')
            ev.pop('_sort_key')

            if ev['entry_type'] == 'invoice':
                total_sales += debit_dec
            elif ev['entry_type'] == 'sales_return':
                total_returns += credit_dec
            elif ev['entry_type'] == 'payment':
                total_payments += credit_dec

            running_balance = _quantize_money(running_balance + debit_dec - credit_dec)
            ev['running_balance'] = float(running_balance)
            entries.append(ev)

        total_sales = _quantize_money(total_sales)
        total_returns = _quantize_money(total_returns)
        total_payments = _quantize_money(total_payments)
        current_balance = _quantize_money(total_sales - total_returns - total_payments)

        customer_data = CustomerSerializer(customer, context={'request': request}).data
        payments_data = CustomerPaymentSerializer(
            all_payments, many=True, context={'request': request}
        ).data

        return Response({
            'customer': customer_data,
            'summary': {
                'total_sales': float(total_sales),
                'total_returns': float(total_returns),
                'total_payments': float(total_payments),
                'current_balance': float(current_balance),
                'active_invoices_count': len(active_invoices),
                'active_returns_count': len(active_returns),
                'active_payments_count': len(active_payments),
            },
            'entries': entries,
            'payments': payments_data,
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
                # قفل الإعدادات والعميل لضمان التسلسل الذري للترقيم حتى لو كان جدول الفواتير فارغاً تماماً
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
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


class CustomerPaymentViewSet(BasePermViewSet):
    """
    دفعات وتحصيلات العملاء (`/api/accounting/payments/`):
    - `GET`, `POST` بصلاحية `accounting_customers`.
    - `POST /api/accounting/payments/<id>/cancel/` بصلاحية `accounting_cancel_invoice`.
    - ترقيم تسلسلي ذري يبدأ من 5001.
    - كل عملية تُسجّل في `AuditLog` بقسم `section='accounting'`.
    """

    queryset = CustomerPayment.objects.select_related(
        'customer', 'created_by', 'cancelled_by'
    )
    serializer_class = CustomerPaymentSerializer
    permission_classes = [CanAccessAccountingCustomers]
    audit_section = ACCOUNTING_AUDIT_SECTION
    audit_noun = 'دفعة عميل'
    http_method_names = ['get', 'post', 'head', 'options']

    def get_permissions(self):
        if getattr(self, 'action', None) == 'cancel':
            return [CanCancelAccountingInvoice()]
        return [CanAccessAccountingCustomers()]

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        params = request.query_params

        customer_filter = (params.get('customer_id') or params.get('customer') or '').strip()
        if customer_filter:
            cust_obj = resolve_by_id(Customer, customer_filter)
            if cust_obj is not None:
                qs = qs.filter(customer=cust_obj)
            else:
                qs = qs.filter(customer__name__icontains=customer_filter)

        status_filter = (params.get('status') or '').strip().lower()
        if status_filter in (CustomerPayment.STATUS_ACTIVE, CustomerPayment.STATUS_CANCELLED):
            qs = qs.filter(status=status_filter)

        method_filter = (params.get('payment_method') or '').strip().lower()
        valid_methods = {m[0] for m in CustomerPayment.METHOD_CHOICES}
        if method_filter in valid_methods:
            qs = qs.filter(payment_method=method_filter)

        date_from = parse_date((params.get('date_from') or '').strip())
        if date_from:
            qs = qs.filter(payment_date__gte=date_from)
        date_to = parse_date((params.get('date_to') or '').strip())
        if date_to:
            qs = qs.filter(payment_date__lte=date_to)

        search = (params.get('search') or '').strip()
        if search:
            latin_q = _to_latin_digits(search)
            q_filter = (
                Q(customer__name__icontains=search)
                | Q(reference_number__icontains=latin_q)
                | Q(notes__icontains=search)
            )
            if latin_q.isdigit():
                q_filter |= Q(payment_number=int(latin_q))
            qs = qs.filter(q_filter)

        qs = qs.order_by('-payment_date', '-payment_number', '-id')
        serializer = CustomerPaymentSerializer(qs, many=True, context={'request': request})
        return Response(serializer.data)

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
            raw_due = (data.get('cheque_due_date') or '').strip() if data.get('cheque_due_date') else ''
            if payment_method == CustomerPayment.METHOD_CHEQUE and raw_due:
                cheque_due_date = parse_date(_to_latin_digits(raw_due))
                if cheque_due_date is None:
                    return Response(
                        {'detail': 'صيغة تاريخ استحقاق الشيك غير صالحة (YYYY-MM-DD).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            notes = str(data.get('notes') or '').strip()

            with transaction.atomic():
                # قفل الإعدادات والعميل لضمان التسلسل الذري للترقيم حتى لو كان جدول الدفعات فارغاً تماماً
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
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
                    payment_date=payment_date,
                    amount=amount,
                    payment_method=payment_method,
                    reference_number=reference_number,
                    cheque_due_date=cheque_due_date,
                    notes=notes,
                    status=CustomerPayment.STATUS_ACTIVE,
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
        'customer', 'factory', 'created_by', 'cancelled_by'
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
        qs = self.get_queryset()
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
                # 1. قفل الإعدادات وصف العميل لمنع أي سباق متزامن أو تضارب ترقيم عند فراغ الجدول
                GlobalSettings.objects.select_for_update(of=('self',)).get(pk=GlobalSettings.get_solo().pk)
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
