"""
نماذج قسم الحسابات المعزولة (المرحلة الثانية + الدفعات والمرتجعات):
- Customer: حسابات العملاء مع نسبة الخصم وبيانات التواصل.
- Invoice: فواتير المبيعات بترقيم تسلسلي يبدأ من 1001.
- InvoiceItem: بنود الفاتورة المرتبطة بمخزن الإنتاج التام (FinishedGoodsStock).
- CustomerPayment: الدفعات والتحصيلات بترقيم تسلسلي يبدأ من 5001.
- SalesReturnInvoice: فواتير مرتجع المبيعات بترقيم تسلسلي يبدأ من 2001.
- SalesReturnItem: بنود فاتورة مرتجع المبيعات المرتبطة بمخزن الإنتاج التام.
"""
from datetime import date
from decimal import Decimal

from django.db import models

from .models_auth import UserProfile, generate_client_id
from .models_production import FactoryBrand, ModelItem


INVOICE_START_NUMBER = 1001
SALES_RETURN_START_NUMBER = 2001
CUSTOMER_PAYMENT_START_NUMBER = 5001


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
