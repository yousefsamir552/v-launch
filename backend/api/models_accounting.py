"""
نماذج قسم الحسابات المعزولة (المرحلة الثانية + الدفعات والمرتجعات + المواسم المالية):
- AccountingSeason: المواسم المالية (مفتوح / مُقفل) مع ضمان وجود موسم واحد نشط (is_current=True).
- CustomerSeasonOpeningBalance: رصيد أول المدة لكل عميل في كل موسم (مرحّل من موسم سابق).
- Customer: حسابات العملاء مع نسبة الخصم وبيانات التواصل.
- Invoice: فواتير المبيعات بترقيم تسلسلي يبدأ من 1001.
- InvoiceItem: بنود الفاتورة المرتبطة بمخزن الإنتاج التام (FinishedGoodsStock).
- CustomerPayment: الدفعات والتحصيلات بترقيم تسلسلي يبدأ من 5001.
- SalesReturnInvoice: فواتير مرتجع المبيعات بترقيم تسلسلي يبدأ من 2001.
- SalesReturnItem: بنود فاتورة مرتجع المبيعات المرتبطة بمخزن الإنتاج التام.
"""
from datetime import date
from decimal import Decimal
import re

from django.db import models

from .models_auth import UserProfile, generate_client_id
from .models_production import FactoryBrand, ModelItem


INVOICE_START_NUMBER = 1001
SALES_RETURN_START_NUMBER = 2001
CUSTOMER_PAYMENT_START_NUMBER = 5001
PAYMENT_COLLECTION_BATCH_START_NUMBER = 1001
CUSTOMER_ADJUSTMENT_START_NUMBER = 7001

_ARABIC_DIACRITICS_RE = re.compile(r'[\u064B-\u065F\u0670\u0640]')
_MULTI_SPACE_RE = re.compile(r'\s+')
_ARABIC_NORM_TRANS = str.maketrans({
    'أ': 'ا',
    'إ': 'ا',
    'آ': 'ا',
    'ٱ': 'ا',
    'ة': 'ه',
    'ى': 'ي',
    'ؤ': 'و',
    'ئ': 'ي',
    '٠': '0',
    '١': '1',
    '٢': '2',
    '٣': '3',
    '٤': '4',
    '٥': '5',
    '٦': '6',
    '٧': '7',
    '٨': '8',
    '٩': '9',
    '۰': '0',
    '۱': '1',
    '۲': '2',
    '۳': '3',
    '۴': '4',
    '۵': '5',
    '۶': '6',
    '۷': '7',
    '۸': '8',
    '۹': '9',
})


def normalize_arabic_drawer_name(name: str) -> str:
    """تطبيع اسم صاحب الشيك عربياً لتوحيد الهمزات والتاء المربوطة والألف المقصورة والتشكيل والمسافات."""
    raw = str(name or '').strip().lower()
    if not raw:
        return ''
    cleaned = _ARABIC_DIACRITICS_RE.sub('', raw).translate(_ARABIC_NORM_TRANS)
    cleaned = _MULTI_SPACE_RE.sub(' ', cleaned).strip()
    return cleaned[:255]


class AccountingSeason(models.Model):
    """موسم مالي لقسم الحسابات (مفتوح للعمليات أو مُقفل ومؤرشف للقراءة فقط)."""

    STATUS_OPEN = 'open'
    STATUS_CLOSED = 'closed'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'مفتوح'),
        (STATUS_CLOSED, 'مُقفل ومؤرشف'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    name = models.CharField(max_length=255, verbose_name="اسم الموسم")
    start_date = models.DateField(default=date.today, verbose_name="تاريخ البداية")
    end_date = models.DateField(null=True, blank=True, verbose_name="تاريخ النهاية")
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_OPEN,
        db_index=True,
        verbose_name="الحالة",
    )
    is_current = models.BooleanField(
        default=False, db_index=True, verbose_name="الموسم الحالي النشط"
    )
    closed_at = models.DateTimeField(
        null=True, blank=True, verbose_name="تاريخ التقفيل"
    )
    closed_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='closed_accounting_seasons',
        verbose_name="أقفله",
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_accounting_seasons',
        verbose_name="أنشأه",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-is_current', '-start_date', '-id']
        verbose_name = "موسم مالي"
        verbose_name_plural = "المواسم المالية"
        constraints = [
            models.UniqueConstraint(
                fields=['is_current'],
                condition=models.Q(is_current=True),
                name='unique_current_accounting_season',
            ),
        ]

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('season')
        if self.status == self.STATUS_CLOSED:
            self.is_current = False
        if self.is_current:
            qs = AccountingSeason.objects.filter(is_current=True)
            if self.pk:
                qs = qs.exclude(pk=self.pk)
            qs.update(is_current=False)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.get_status_display()})"


class Customer(models.Model):
    """حساب عميل في قسم الحسابات مع نسبة الخصم الافتراضية."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    name = models.CharField(max_length=255, verbose_name="اسم العميل")
    discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="نسبة الخصم %",
    )
    phone = models.CharField(
        max_length=50, blank=True, default='', verbose_name="رقم الهاتف"
    )
    address = models.TextField(blank=True, default='', verbose_name="العنوان")
    is_active = models.BooleanField(default=True, verbose_name="نشط")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_customers',
        verbose_name="أنشأه",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "عميل"
        verbose_name_plural = "العملاء"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('cust')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.discount_percentage}%)"


class CustomerSeasonOpeningBalance(models.Model):
    """رصيد أول المدة لعميل معيّن في موسم مالي (موجب = مدين عليه لنا، سالب = دائن ليه عندنا)."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    season = models.ForeignKey(
        AccountingSeason,
        on_delete=models.CASCADE,
        related_name='opening_balances',
        verbose_name="الموسم المالي",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.CASCADE,
        related_name='season_opening_balances',
        verbose_name="العميل",
    )
    opening_balance = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="رصيد أول المدة",
    )
    carried_from_season = models.ForeignKey(
        AccountingSeason,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='carried_out_balances',
        verbose_name="مرحّل من موسم",
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('season', 'customer')
        ordering = ['season', 'customer']
        verbose_name = "رصيد أول مدة للعميل"
        verbose_name_plural = "أرصدة أول المدة للعملاء"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('opbal')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.customer.name} — {self.season.name}: {self.opening_balance}"


class Invoice(models.Model):
    """فاتورة مبيعات تسلسلية (تبدأ من 1001) مرتبطة بخصم ذري من مخزن الإنتاج التام."""

    STATUS_ACTIVE = 'active'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_ACTIVE, 'فعّالة'),
        (STATUS_CANCELLED, 'ملغاة'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    invoice_number = models.PositiveIntegerField(
        unique=True, db_index=True, verbose_name="رقم الفاتورة"
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='invoices',
        verbose_name="العميل",
    )
    season = models.ForeignKey(
        AccountingSeason,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='invoices',
        verbose_name="الموسم المالي",
    )
    factory = models.ForeignKey(
        FactoryBrand,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='invoices',
        verbose_name="المصنع / البراند",
    )
    invoice_date = models.DateField(default=date.today, verbose_name="تاريخ الفاتورة")
    subtotal = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="إجمالي السعر قبل الخصم",
    )
    discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="نسبة الخصم %",
    )
    discount_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="قيمة الخصم",
    )
    total_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="الصافي بعد الخصم",
    )
    total_items_count = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي الأصناف"
    )
    total_pieces_count = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي عدد القطع"
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_ACTIVE,
        db_index=True,
        verbose_name="الحالة",
    )
    cancelled_at = models.DateTimeField(
        null=True, blank=True, verbose_name="تاريخ الإلغاء"
    )
    cancelled_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cancelled_invoices',
        verbose_name="أُلغيت بواسطة",
    )
    cancel_reason = models.TextField(blank=True, default='', verbose_name="سبب الإلغاء")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_invoices',
        verbose_name="أنشأها",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-invoice_number', '-id']
        verbose_name = "فاتورة"
        verbose_name_plural = "الفواتير"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('inv')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"فاتورة #{self.invoice_number} - {self.customer.name}"


class InvoiceItem(models.Model):
    """بند واحد داخل الفاتورة مرتبط بموديل من مخزن الإنتاج التام."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        related_name='items',
        verbose_name="الفاتورة",
    )
    line_number = models.PositiveIntegerField(default=1, verbose_name="التسلسل")
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.PROTECT,
        related_name='invoice_items',
        verbose_name="الموديل",
    )
    model_code = models.CharField(max_length=100, verbose_name="كود الموديل")
    description = models.CharField(
        max_length=255, blank=True, default='', verbose_name="الوصف"
    )
    quantity_pieces = models.PositiveIntegerField(verbose_name="الكمية (بالقطعة)")
    unit_price = models.DecimalField(
        max_digits=12, decimal_places=2, verbose_name="سعر القطعة"
    )
    line_total = models.DecimalField(
        max_digits=14, decimal_places=2, verbose_name="الإجمالي"
    )

    class Meta:
        ordering = ['line_number', 'id']
        verbose_name = "بند فاتورة"
        verbose_name_plural = "بنود الفواتير"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('inv-item')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"#{self.invoice.invoice_number} - {self.model_code} x {self.quantity_pieces}"


class PaymentCollectionBatch(models.Model):
    """كشف تحصيل جماعي سريع للمحصّل يجمع عدة دفعات عملاء بترقيم تسلسلي يبدأ من 1001."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    batch_number = models.PositiveIntegerField(
        unique=True, db_index=True, verbose_name="رقم كشف التحصيل"
    )
    season = models.ForeignKey(
        AccountingSeason,
        on_delete=models.PROTECT,
        related_name='payment_batches',
        verbose_name="الموسم المالي",
    )
    collection_date = models.DateField(
        default=date.today, db_index=True, verbose_name="تاريخ التحصيل"
    )
    collector_name = models.CharField(
        max_length=150, blank=True, default='', verbose_name="اسم المحصّل"
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    total_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="إجمالي الكشف",
    )
    total_count = models.PositiveIntegerField(
        default=0, verbose_name="عدد الدفعات"
    )
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_payment_batches',
        verbose_name="أنشأه",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-batch_number', '-id']
        verbose_name = "كشف تحصيل جماعي"
        verbose_name_plural = "كشوف التحصيل الجماعية"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pbatch')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"كشف تحصيل #{self.batch_number} ({self.total_amount})"


class CustomerPayment(models.Model):
    """دفعة / تحصيل مسجل لحساب عميل بترقيم تسلسلي ذري يبدأ من 5001."""

    METHOD_CASH = 'cash'
    METHOD_BANK_TRANSFER = 'bank_transfer'
    METHOD_CHEQUE = 'cheque'
    METHOD_OTHER = 'other'
    METHOD_CHOICES = [
        (METHOD_CASH, 'نقدي'),
        (METHOD_BANK_TRANSFER, 'تحويل بنكي'),
        (METHOD_CHEQUE, 'شيك'),
        (METHOD_OTHER, 'أخرى'),
    ]

    STATUS_ACTIVE = 'active'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_ACTIVE, 'فعّالة'),
        (STATUS_CANCELLED, 'ملغاة'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    payment_number = models.PositiveIntegerField(
        unique=True, db_index=True, verbose_name="رقم الدفعة / الإيصال"
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='payments',
        verbose_name="العميل",
    )
    season = models.ForeignKey(
        AccountingSeason,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='payments',
        verbose_name="الموسم المالي",
    )
    collection_batch = models.ForeignKey(
        PaymentCollectionBatch,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='payments',
        verbose_name="كشف التحصيل الجماعي",
    )
    payment_date = models.DateField(default=date.today, verbose_name="تاريخ الدفعة")
    amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        verbose_name="المبلغ",
    )
    payment_method = models.CharField(
        max_length=30,
        choices=METHOD_CHOICES,
        default=METHOD_CASH,
        db_index=True,
        verbose_name="طريقة الدفع",
    )
    reference_number = models.CharField(
        max_length=100,
        blank=True,
        default='',
        verbose_name="رقم الشيك أو التحويل",
    )
    cheque_due_date = models.DateField(
        null=True, blank=True, verbose_name="تاريخ استحقاق الشيك"
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_ACTIVE,
        db_index=True,
        verbose_name="الحالة",
    )
    cancelled_at = models.DateTimeField(
        null=True, blank=True, verbose_name="تاريخ الإلغاء"
    )
    cancelled_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cancelled_customer_payments',
        verbose_name="أُلغيت بواسطة",
    )
    cancel_reason = models.TextField(blank=True, default='', verbose_name="سبب الإلغاء")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_customer_payments',
        verbose_name="أنشأها",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-payment_number', '-id']
        verbose_name = "دفعة عميل"
        verbose_name_plural = "دفعات العملاء"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pay')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"دفعة #{self.payment_number} - {self.customer.name} ({self.amount})"


class SalesReturnInvoice(models.Model):
    """فاتورة مرتجع مبيعات تسلسلية (تبدأ من 2001) تعيد الكميات ذرياً لمخزن الإنتاج التام."""

    STATUS_ACTIVE = 'active'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_ACTIVE, 'فعّالة'),
        (STATUS_CANCELLED, 'ملغاة'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    return_number = models.PositiveIntegerField(
        unique=True, db_index=True, verbose_name="رقم فاتورة المرتجع"
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='sales_returns',
        verbose_name="العميل",
    )
    season = models.ForeignKey(
        AccountingSeason,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='sales_returns',
        verbose_name="الموسم المالي",
    )
    factory = models.ForeignKey(
        FactoryBrand,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='sales_returns',
        verbose_name="المصنع / البراند",
    )
    return_date = models.DateField(default=date.today, verbose_name="تاريخ المرتجع")
    subtotal = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="إجمالي السعر قبل الخصم",
    )
    discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="نسبة الخصم %",
    )
    discount_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="قيمة الخصم",
    )
    total_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="صافي المرتجع بعد الخصم",
    )
    total_items_count = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي الأصناف"
    )
    total_pieces_count = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي عدد القطع"
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_ACTIVE,
        db_index=True,
        verbose_name="الحالة",
    )
    reason = models.TextField(blank=True, default='', verbose_name="سبب المرتجع")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    cancelled_at = models.DateTimeField(
        null=True, blank=True, verbose_name="تاريخ الإلغاء"
    )
    cancelled_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cancelled_sales_returns',
        verbose_name="أُلغيت بواسطة",
    )
    cancel_reason = models.TextField(blank=True, default='', verbose_name="سبب الإلغاء")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_sales_returns',
        verbose_name="أنشأها",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-return_number', '-id']
        verbose_name = "فاتورة مرتجع مبيعات"
        verbose_name_plural = "فواتير مرتجع المبيعات"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('sret')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"مرتجع #{self.return_number} - {self.customer.name}"


class SalesReturnItem(models.Model):
    """بند واحد داخل فاتورة مرتجع المبيعات."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    sales_return = models.ForeignKey(
        SalesReturnInvoice,
        on_delete=models.CASCADE,
        related_name='items',
        verbose_name="فاتورة المرتجع",
    )
    line_number = models.PositiveIntegerField(default=1, verbose_name="التسلسل")
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.PROTECT,
        related_name='sales_return_items',
        verbose_name="الموديل",
    )
    model_code = models.CharField(max_length=100, verbose_name="كود الموديل")
    description = models.CharField(
        max_length=255, blank=True, default='', verbose_name="الوصف"
    )
    quantity_pieces = models.PositiveIntegerField(verbose_name="الكمية المرتجعة (بالقطعة)")
    unit_price = models.DecimalField(
        max_digits=12, decimal_places=2, verbose_name="سعر القطعة"
    )
    line_total = models.DecimalField(
        max_digits=14, decimal_places=2, verbose_name="الإجمالي"
    )

    class Meta:
        ordering = ['line_number', 'id']
        verbose_name = "بند فاتورة مرتجع"
        verbose_name_plural = "بنود فواتير المرتجع"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('sret-item')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"مرتجع #{self.sales_return.return_number} - {self.model_code} x {self.quantity_pieces}"


class CustomerCheque(models.Model):
    """شيك مسجل في محفظة الشيكات مع خصم فوري من العميل وتتبع التظهير والارتداد والتحصيل اليدوي."""

    STATUS_IN_PORTFOLIO = 'in_portfolio'
    STATUS_DEPOSITED = 'deposited'
    STATUS_COLLECTED = 'collected'
    STATUS_ENDORSED = 'endorsed'
    STATUS_BOUNCED = 'bounced'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_IN_PORTFOLIO, 'في الحافظة'),
        (STATUS_DEPOSITED, 'في البنك للتحصيل'),
        (STATUS_COLLECTED, 'تم التحصيل'),
        (STATUS_ENDORSED, 'مُظهَّر / خرج لطرف تاني'),
        (STATUS_BOUNCED, 'مرتد'),
        (STATUS_CANCELLED, 'ملغى'),
    ]

    MANUAL_STATUS_PENDING = 'pending'
    MANUAL_STATUS_COLLECTED = 'collected_manually'
    MANUAL_STATUS_WRITTEN_OFF = 'written_off'
    MANUAL_STATUS_CHOICES = [
        (MANUAL_STATUS_PENDING, 'قيد المتابعة اليدوية'),
        (MANUAL_STATUS_COLLECTED, 'تم التحصيل اليدوي'),
        (MANUAL_STATUS_WRITTEN_OFF, 'تسوية / إغلاق'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    season = models.ForeignKey(
        AccountingSeason,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='cheques',
        verbose_name="الموسم المالي",
    )
    drawer_name = models.CharField(
        max_length=255, db_index=True, verbose_name="اسم صاحب الشيك (الساحب)"
    )
    drawer_name_normalized = models.CharField(
        max_length=255,
        db_index=True,
        blank=True,
        default='',
        verbose_name="اسم الساحب المطبّع",
    )
    cheque_number = models.CharField(
        max_length=100, db_index=True, verbose_name="رقم الشيك"
    )
    bank_name = models.CharField(
        max_length=150, blank=True, default='', verbose_name="اسم البنك"
    )
    amount = models.DecimalField(
        max_digits=14, decimal_places=2, verbose_name="المبلغ"
    )
    received_date = models.DateField(
        default=date.today, verbose_name="تاريخ الاستلام"
    )
    due_date = models.DateField(
        db_index=True, verbose_name="تاريخ الاستحقاق"
    )
    image_url = models.TextField(
        blank=True, default='', verbose_name="صورة الشيك"
    )
    received_from_customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='cheques',
        verbose_name="العميل الوارد منه الشيك",
    )
    linked_payment = models.OneToOneField(
        CustomerPayment,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='cheque',
        verbose_name="الدفعة المرتبطة بحساب العميل",
    )
    status = models.CharField(
        max_length=30,
        choices=STATUS_CHOICES,
        default=STATUS_IN_PORTFOLIO,
        db_index=True,
        verbose_name="الحالة",
    )

    # بيانات التظهير (خروج الشيك لطرف تاني)
    endorsed_to_name = models.CharField(
        max_length=255, blank=True, default='', verbose_name="مُظهَّر إلى"
    )
    endorsed_date = models.DateField(
        null=True, blank=True, verbose_name="تاريخ التظهير"
    )
    endorsed_notes = models.TextField(
        blank=True, default='', verbose_name="ملاحظات التظهير"
    )

    # بيانات الشيك المرتد والتحصيل اليدوي
    bounced_date = models.DateField(
        null=True, blank=True, verbose_name="تاريخ الارتداد"
    )
    bounce_reason = models.TextField(
        blank=True, default='', verbose_name="سبب الارتداد"
    )
    manual_collection_status = models.CharField(
        max_length=30,
        choices=MANUAL_STATUS_CHOICES,
        default=MANUAL_STATUS_PENDING,
        db_index=True,
        verbose_name="حالة التحصيل اليدوي",
    )
    manual_collected_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="المبلغ المحصّل يدوياً",
    )
    manual_collected_date = models.DateField(
        null=True, blank=True, verbose_name="تاريخ التحصيل اليدوي"
    )
    manual_collection_notes = models.TextField(
        blank=True, default='', verbose_name="ملاحظات التحصيل اليدوي"
    )

    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_cheques',
        verbose_name="أنشأه",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['due_date', '-created_at', '-id']
        verbose_name = "شيك عميل"
        verbose_name_plural = "محفظة الشيكات"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('chq')
        self.drawer_name_normalized = normalize_arabic_drawer_name(self.drawer_name)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"شيك #{self.cheque_number} - {self.drawer_name} ({self.amount})"


class BadChequeDrawer(models.Model):
    """قائمة تحذيرية يدوية لأصحاب الشيكات السيئة تكمّل الإحصاء التلقائي من الشيكات المرتدة."""

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    drawer_name = models.CharField(max_length=255, verbose_name="اسم صاحب الشيك")
    drawer_name_normalized = models.CharField(
        max_length=255, unique=True, db_index=True, verbose_name="الاسم المطبّع"
    )
    risk_note = models.TextField(blank=True, default='', verbose_name="سبب التحذير")
    is_active = models.BooleanField(default=True, db_index=True, verbose_name="نشط")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_bad_cheque_drawers',
        verbose_name="أضافه",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "صاحب شيك سيئ (تحذير يدوي)"
        verbose_name_plural = "قائمة أصحاب الشيكات السيئة"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('bchq')
        self.drawer_name_normalized = normalize_arabic_drawer_name(self.drawer_name)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"تحذير: {self.drawer_name}"


class CustomerAdjustment(models.Model):
    """إشعار خصم أو تسوية لحساب عميل بترقيم تسلسلي يبدأ من 7001 (خصم بأثر رجعي، كسر موسم، عيدية، تسوية أخرى)."""

    TYPE_RETROACTIVE_DISCOUNT = 'retroactive_discount'
    TYPE_CLEARANCE_BREAK = 'clearance_break'
    TYPE_EID_BONUS = 'eid_bonus'
    TYPE_OTHER_CREDIT = 'other_credit'
    TYPE_CHOICES = [
        (TYPE_RETROACTIVE_DISCOUNT, 'إشعار خصم بأثر رجعي'),
        (TYPE_CLEARANCE_BREAK, 'كسر موسم / جرد بضاعة'),
        (TYPE_EID_BONUS, 'عيدية / حافز موسمي'),
        (TYPE_OTHER_CREDIT, 'تسوية خصم أخرى'),
    ]

    STATUS_ACTIVE = 'active'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_ACTIVE, 'فعّال'),
        (STATUS_CANCELLED, 'ملغي'),
    ]

    client_id = models.CharField(
        max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف"
    )
    adjustment_number = models.PositiveIntegerField(
        unique=True, db_index=True, verbose_name="رقم إشعار التسوية"
    )
    season = models.ForeignKey(
        AccountingSeason,
        on_delete=models.PROTECT,
        related_name='adjustments',
        verbose_name="الموسم المالي",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='adjustments',
        verbose_name="العميل",
    )
    adjustment_type = models.CharField(
        max_length=40,
        choices=TYPE_CHOICES,
        default=TYPE_OTHER_CREDIT,
        db_index=True,
        verbose_name="نوع التسوية",
    )
    adjustment_date = models.DateField(
        default=date.today, db_index=True, verbose_name="تاريخ الإشعار"
    )
    amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        verbose_name="صافي مبلغ الخصم / التسوية",
    )
    old_discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        verbose_name="نسبة الخصم القديمة %",
    )
    new_discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        verbose_name="نسبة الخصم الجديدة %",
    )
    base_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="المبلغ الأساسي الخاضع للخصم",
    )
    related_invoices = models.ManyToManyField(
        Invoice,
        blank=True,
        related_name='adjustments',
        verbose_name="الفواتير المشمولة",
    )
    items_breakdown = models.JSONField(
        default=list,
        blank=True,
        verbose_name="تفاصيل الموديلات وجرد مخزن العميل",
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_ACTIVE,
        db_index=True,
        verbose_name="الحالة",
    )
    cancelled_at = models.DateTimeField(
        null=True, blank=True, verbose_name="تاريخ الإلغاء"
    )
    cancelled_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cancelled_customer_adjustments',
        verbose_name="أُلغي بواسطة",
    )
    cancel_reason = models.TextField(blank=True, default='', verbose_name="سبب الإلغاء")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_customer_adjustments',
        verbose_name="أنشأه",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-adjustment_number', '-id']
        verbose_name = "إشعار خصم وتسوية"
        verbose_name_plural = "إشعارات الخصم والتسويات"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('adj')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"إشعار #{self.adjustment_number} - {self.customer.name} ({self.amount})"
