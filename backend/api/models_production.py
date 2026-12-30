from django.db import models
from django.contrib.auth.models import User
import uuid
from .storage_r2 import guard_image_field
from .models_auth import *
from .models_warehouse import *


class FactoryBrand(models.Model):
    """
    المصانع / البراندات المعتمدة لإنتاج الموديلات وإصدار الفواتير والأوراق.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    name = models.CharField(max_length=150, unique=True, verbose_name="اسم المصنع / البراند")
    subtitle = models.CharField(max_length=160, blank=True, default='', verbose_name="الوصف المختصر")
    phone = models.CharField(max_length=60, blank=True, default='', verbose_name="رقم الهاتف")
    address = models.CharField(max_length=240, blank=True, default='', verbose_name="العنوان")
    invoice_note = models.CharField(max_length=240, blank=True, default='', verbose_name="ملاحظة الفواتير والمطبوعات")
    logo_url = models.TextField(blank=True, default='', verbose_name="شعار / لوجو المصنع")
    is_active = models.BooleanField(default=True, db_index=True, verbose_name="نشط")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['name', 'id']
        verbose_name = "مصنع / براند"
        verbose_name_plural = "المصانع / البراندات"

    def save(self, *args, **kwargs):
        guard_image_field(self, 'logo_url', 'شعار المصنع')
        if not self.client_id:
            self.client_id = generate_client_id('fac')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class ModelItem(models.Model):
    STATUS_CHOICES = [
        ('مرحلة التصميم', 'مرحلة التصميم'),
        ('تصميم', 'تصميم'),
        ('في القص', 'في القص'),
        ('جاري القص', 'جاري القص'),
        ('العد قبل الطباعة', 'العد قبل الطباعة'),
        ('فرز قبل الطباعة', 'فرز قبل الطباعة'),
        ('فرز وكنترول', 'فرز وكنترول (قبل الطباعة)'),
        ('جاهز للطباعة / التجميع', 'جاهز للطباعة / التجميع'),
        ('جاهز للمطبعة', 'جاهز للمطبعة'),
        ('مرسل للمطبعة', 'مرسل للمطبعة'),
        ('في المطبعة', 'في المطبعة'),
        ('العد بعد الطباعة', 'العد بعد الطباعة'),
        ('في قسم المكن', 'في قسم المكن (الخياطة)'),
        ('العد بعد المكن', 'العد بعد المكن (الفحص النهائي)'),
        ('في التشطيب', 'في التشطيب'),
        ('في المكواة', 'في المكواة'),
        ('في التعبئة والتغليف', 'في التعبئة والتغليف'),
        ('جاهز للدَست', 'جاهز للدَست'),
        ('مخزن الإنتاج التام', 'مخزن الإنتاج التام'),
        ('مكتمل الإنتاج', 'مكتمل الإنتاج (مخزن الإنتاج)'),
    ]

    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model_code = models.CharField(max_length=100, unique=True, verbose_name="كود الموديل")
    model_type = models.CharField(max_length=100, blank=True, null=True, verbose_name="نوع الموديل")
    factory = models.ForeignKey(
        FactoryBrand,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='models',
        verbose_name="المصنع / البراند",
    )
    status = models.CharField(max_length=50, choices=STATUS_CHOICES, default='مرحلة التصميم', db_index=True, verbose_name="الحالة")
    size_category_id = models.CharField(max_length=100, blank=True, null=True, verbose_name="فئة المقاسات")
    main_marker_url = models.CharField(max_length=255, blank=True, default='', verbose_name="الماركر الأساسي")
    print_marker_url = models.CharField(max_length=255, blank=True, default='', verbose_name="ماركر الطباعة")

    target_cut_quantity = models.IntegerField(default=0, verbose_name="العدد المستهدف للقص")
    total_cut_pieces = models.IntegerField(default=0, verbose_name="العدد المقصوص فعلياً")

    # --- Per-part tracking (تيشرت / بنطلون / جاكيت / قطعة واحدة) ---
    # Explicit list of garment parts this model is composed of, e.g. ["shirt", "pants"].
    # Left empty for legacy rows: services.get_model_parts() infers a safe default.
    garment_parts = models.JSONField(default=list, blank=True, verbose_name="قطع الموديل")
    # Model-level garment composition selected by the user; drives which parts appear.
    garment_composition = models.CharField(
        max_length=30,
        choices=GARMENT_COMPOSITION_CHOICES,
        default=DEFAULT_GARMENT_COMPOSITION,
        blank=True,
        verbose_name="تكوين قطع الموديل",
    )
    # Independent stage per garment part, e.g. {"shirt": "ironing", "pants": "finishing"}.
    # This is the single source of truth for the assembly / packaging section.
    part_stages = models.JSONField(
        default=dict,
        blank=True,
        verbose_name="مراحل القطع المستقلة",
    )
    # Total cut pieces per part (aggregated from CuttingRecord.part_type)
    cut_shirt_pieces = models.IntegerField(default=0, blank=True, verbose_name="المقصوص تيشرت")
    cut_pants_pieces = models.IntegerField(default=0, blank=True, verbose_name="المقصوص بنطلون")
    cut_jacket_pieces = models.IntegerField(default=0, blank=True, verbose_name="المقصوص جاكيت")
    # Latest good counted quantity per part (aggregated from QCRecord.part_type)
    qc_shirt_pieces = models.IntegerField(default=0, blank=True, verbose_name="السليم تيشرت")
    qc_pants_pieces = models.IntegerField(default=0, blank=True, verbose_name="السليم بنطلون")
    qc_jacket_pieces = models.IntegerField(default=0, blank=True, verbose_name="السليم جاكيت")

    # Stage Counts
    count_before_print = models.IntegerField(default=0, blank=True, null=True, verbose_name="العد قبل الطباعة")
    count_after_print = models.IntegerField(default=0, blank=True, null=True, verbose_name="العد بعد الطباعة")
    count_after_sewing = models.IntegerField(default=0, blank=True, null=True, verbose_name="العد بعد المكن")

    cutter_name = models.CharField(max_length=150, blank=True, null=True, verbose_name="المقصدار")
    spreader_name = models.CharField(max_length=150, blank=True, null=True, verbose_name="الفراش")

    # Printing info
    print_house = models.CharField(max_length=150, blank=True, null=True, verbose_name="المطبعة")
    print_expected_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام المتوقع من المطبعة")
    print_cost_per_piece = models.DecimalField(max_digits=10, decimal_places=2, default=0.0, verbose_name="تكلفة الطباعة للقطعة")

    # Sewing workshop info
    sewing_workshop = models.CharField(max_length=150, blank=True, null=True, verbose_name="اسم ورشة المكن / الخياطة")
    sewing_expected_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام المتوقع من ورشة المكن")
    sewing_pieces_count = models.IntegerField(default=0, verbose_name="عدد القطع بورشة المكن")

    # Split Sewing independent tracking for Shirt & Pants
    sewing_shirt_workshop = models.CharField(max_length=150, blank=True, null=True, verbose_name="ورشة مكن التيشرت")
    sewing_shirt_expected_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام التيشرت")
    sewing_shirt_status = models.CharField(max_length=50, default="ready", verbose_name="حالة خياطة التيشرت")
    sewing_shirt_pieces = models.IntegerField(default=0, verbose_name="عدد قطع التيشرت")

    sewing_pants_workshop = models.CharField(max_length=150, blank=True, null=True, verbose_name="ورشة مكن البنطلون")
    sewing_pants_expected_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام البنطلون")
    sewing_pants_status = models.CharField(max_length=50, default="ready", verbose_name="حالة خياطة البنطلون")
    sewing_pants_pieces = models.IntegerField(default=0, verbose_name="عدد قطع البنطلون")

    # Design & Operating Notes
    design_notes = models.TextField(blank=True, null=True, default='', verbose_name="ملاحظات قسم التصميم")
    notes_shirt = models.TextField(blank=True, null=True, default='', verbose_name="ملاحظات تشغيل التيشرت")
    notes_pants = models.TextField(blank=True, null=True, default='', verbose_name="ملاحظات تشغيل البنطلون")
    notes_jacket = models.TextField(blank=True, null=True, default='', verbose_name="ملاحظات تشغيل الجاكيت")

    colored_at = models.CharField(max_length=100, blank=True, null=True, verbose_name="تاريخ التلوين")
    cut_at = models.CharField(max_length=100, blank=True, null=True, verbose_name="تاريخ القص")

    image = models.TextField(blank=True, null=True, verbose_name="صورة الموديل (رابط أو Base64)")
    routing_mode = models.CharField(
        max_length=20,
        default='legacy',
        db_index=True,
        verbose_name="وضع خط السير",
    )
    # Manual Accessories Readiness Confirmation & Sewing Entry Soft-Gate
    accessories_ready_for_sewing = models.BooleanField(
        default=False,
        verbose_name="تأكيد جاهزية إكسسوارات الموديل للمكن",
    )
    accessories_ready_confirmed_by = models.CharField(
        max_length=150,
        blank=True,
        default='',
        verbose_name="مؤكِّد جاهزية الإكسسوارات",
    )
    accessories_ready_confirmed_at = models.DateTimeField(
        null=True,
        blank=True,
        verbose_name="تاريخ تأكيد جاهزية الإكسسوارات",
    )
    entered_sewing_without_accessories_confirmation = models.BooleanField(
        default=False,
        verbose_name="دخل المكن بدون تأكيد جاهزية الإكسسوارات",
    )
    sewing_accessories_override_by = models.CharField(
        max_length=150,
        blank=True,
        default='',
        verbose_name="المسؤول عن تجاوز بوابة الإكسسوارات",
    )
    sewing_accessories_override_at = models.DateTimeField(
        null=True,
        blank=True,
        verbose_name="تاريخ تجاوز بوابة الإكسسوارات",
    )
    sewing_accessories_override_reason = models.TextField(
        blank=True,
        default='',
        verbose_name="سبب الدخول للمكن بدون تأكيد الإكسسوارات",
    )
    is_deleted = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def save(self, *args, **kwargs):
        guard_image_field(self, 'image', 'صورة الموديل')
        if not self.client_id:
            self.client_id = generate_client_id('mod')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.model_code} - {self.status}"


class ModelRoutingGroup(models.Model):
    """مجموعة القطع التي تُقص في فرشة واحدة وتتجّمع مجدداً ككارت واحد في قسم المكن."""
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='routing_groups',
        verbose_name="الموديل",
    )
    name = models.CharField(max_length=100, verbose_name="اسم المجموعة")
    garment_type = models.CharField(max_length=40, default='custom', verbose_name="نوع القطعة")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="ترتيب العرض")

    class Meta:
        ordering = ['sort_order', 'id']
        verbose_name = "مجموعة خط سير موديل"
        verbose_name_plural = "مجموعات خط سير الموديلات"

    def __str__(self):
        return f"{self.model_item.model_code} — {self.name}"


class ModelRoutingPiece(models.Model):
    """القطعة / الخط المستقل الذي يتحرك بكارته الخاص باسمه قبل التجميع في المكن."""
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='routing_pieces',
        verbose_name="الموديل",
    )
    group = models.ForeignKey(
        ModelRoutingGroup,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='pieces',
        verbose_name="المجموعة",
    )
    name = models.CharField(max_length=100, verbose_name="اسم القطعة")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="ترتيب العرض")
    current_step_index = models.PositiveIntegerField(default=1, verbose_name="رقم الخطوة الحالية")
    canvas_layout = models.JSONField(default=dict, blank=True, verbose_name="مخطط اللوحة البصرية")

    class Meta:
        ordering = ['sort_order', 'id']
        verbose_name = "قطعة خط سير موديل"
        verbose_name_plural = "قطع خط سير الموديلات"

    def __str__(self):
        return f"{self.model_item.model_code} — {self.name}"


class ModelRoutingStep(models.Model):
    """الخطوات الخطية المترجمة والمرقّمة من الرسمة البصرية لكل قطعة."""
    piece = models.ForeignKey(
        ModelRoutingPiece,
        on_delete=models.CASCADE,
        related_name='steps',
        verbose_name="القطعة",
    )
    step_index = models.PositiveIntegerField(verbose_name="رقم الخطوة")
    stage_key = models.CharField(max_length=40, verbose_name="مفتاح المرحلة")
    cycle_number = models.PositiveIntegerField(default=1, verbose_name="رقم الدورة")
    source_node_id = models.CharField(max_length=64, blank=True, default='', verbose_name="معرف العقدة المصدر")
    label = models.CharField(max_length=120, blank=True, default='', verbose_name="التسمية")

    class Meta:
        ordering = ['step_index']
        unique_together = ('piece', 'step_index')
        verbose_name = "خطوة خط سير قطعة"
        verbose_name_plural = "خطوات خط سير القطع"

    def __str__(self):
        return f"{self.piece.name} #{self.step_index}: {self.stage_key} (دورة {self.cycle_number})"


class ModelRequirement(models.Model):
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="requirements", verbose_name="الموديل")
    color = models.ForeignKey(FabricColor, on_delete=models.CASCADE, related_name="requirements", verbose_name="اللون")
    part_name = models.CharField(max_length=150, verbose_name="اسم القطعة / الجزء")
    planned_quantity = models.FloatField(default=0.0, verbose_name="الكمية المخططة")
    # سعر الوحدة التاريخي وقت ربط المتطلب بالموديل (لحساب التكلفة الفعلية لاحقاً).
    unit_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر الوحدة وقت العملية")

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('req')
        super().save(*args, **kwargs)


class ModelAccessory(models.Model):
    TARGET_TYPES = [
        ('shirt', 'تيشرت'),
        ('pants', 'بنطلون'),
        ('jacket', 'جاكيت'),
        ('single', 'قطعة واحدة'),
    ]
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="accessories")
    accessory_id_ref = models.CharField(max_length=100, blank=True, null=True, verbose_name="معرف الإكسسوار بالمخزن")
    accessory_code = models.CharField(max_length=100, blank=True, null=True, verbose_name="كود الإكسسوار")
    accessory_name = models.CharField(max_length=200, verbose_name="اسم الإكسسوار")
    target_type = models.CharField(max_length=20, choices=TARGET_TYPES, default='shirt', verbose_name="القسم المستهدف")
    piece_consumption = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('1'), verbose_name="استهلاك القطعة الواحدة")
    planned_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0'), verbose_name="الكمية المخططة")
    unit = models.CharField(max_length=50, default="قطعة", verbose_name="الوحدة")
    image = models.TextField(blank=True, null=True, verbose_name="صورة الإكسسوار")
    # سعر الوحدة التاريخي وقت الصرف للموديل (لحساب التكلفة الفعلية لاحقاً).
    unit_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر الوحدة وقت العملية")
    # دورة صرف الإكسسوار: يبقى محجوزاً حتى يؤكّد أمين مخزن الإكسسوارات الصرف الفعلي.
    is_issued = models.BooleanField(default=False, verbose_name="تم صرف الإكسسوار فعلياً")
    issued_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0'), verbose_name="الكمية المصروفة فعلياً")
    issued_to = models.CharField(max_length=150, blank=True, default='', verbose_name="اسم المستلم")
    issued_at = models.CharField(max_length=100, blank=True, default='', verbose_name="تاريخ ووقت الصرف")
    issued_by = models.CharField(max_length=150, blank=True, default='', verbose_name="أمين المخزن المنفذ للصرف")
    # الربط الاختياري بمجموعة الإكسسوارات الجاهزة التي أُضيف منها هذا الصنف للموديل.
    source_group_id = models.CharField(
        max_length=120,
        blank=True,
        default='',
        db_index=True,
        verbose_name="معرف مجموعة الإكسسوارات المصدر",
    )
    source_group_name = models.CharField(
        max_length=200,
        blank=True,
        default='',
        verbose_name="اسم مجموعة الإكسسوارات المصدر",
    )

    def save(self, *args, **kwargs):
        guard_image_field(self, 'image', 'صورة الإكسسوار')
        if not self.client_id:
            self.client_id = generate_client_id('macc')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.accessory_name} ({self.get_target_type_display()}) for {self.model.model_code}"


class ModelTimeline(models.Model):
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="timeline")
    stage = models.CharField(max_length=100, verbose_name="المرحلة")
    title = models.CharField(max_length=200, blank=True, null=True, verbose_name="العنوان")
    timestamp = models.DateTimeField(auto_now_add=True, verbose_name="التاريخ والوقت")
    timestamp_str = models.CharField(max_length=100, blank=True, null=True, verbose_name="التوقيت النصي")
    notes = models.TextField(blank=True, null=True, verbose_name="تفاصيل وملاحظات")
    user = models.CharField(max_length=150, blank=True, null=True, verbose_name="المستخدم المسؤول")
    details = models.JSONField(default=dict, blank=True, verbose_name="بيانات المرحلة التفصيلية وقت الحدث")

    class Meta:
        ordering = ['-timestamp', '-id']

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('tl')
        super().save(*args, **kwargs)


class ModelChatterNote(models.Model):
    """
    ملاحظات وتعليقات الفريق داخل صفحة الموديل (Odoo Chatter):
    تُدمج زمنياً مع أحداث ModelTimeline التلقائية مع دعم @منشن وإرفاق صورة عبر R2.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='chatter_notes',
        verbose_name="الموديل",
    )
    author = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='model_chatter_notes',
        verbose_name="الكاتب",
    )
    author_name = models.CharField(max_length=150, blank=True, default='', verbose_name="اسم الكاتب")
    body = models.TextField(blank=True, default='', verbose_name="الملاحظة")
    mentioned_user_keys = models.JSONField(
        default=list,
        blank=True,
        verbose_name="معرفات المستخدمين المذكورين",
    )
    attachment_url = models.TextField(blank=True, default='', verbose_name="رابط الصورة المرفقة")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="تاريخ الإنشاء")

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "ملاحظة موديل (Chatter)"
        verbose_name_plural = "ملاحظات الموديلات (Chatter)"

    def save(self, *args, **kwargs):
        if self.attachment_url:
            guard_image_field(self, 'attachment_url', 'صورة مرفق الملاحظة')
        if not self.client_id:
            self.client_id = generate_client_id('mchat')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"Chatter #{self.pk} ({self.model_item.model_code}) by {self.author_name or 'مستخدم'}"


class CuttingRecord(models.Model):
    """
    Cutting Spread / Lay (فرشة قص):
    Records a complete spread with:
    - spreader_name: اسم الشخص الذي قام بالفرش (الفراش)
    - cutter_name: اسم المقصدار / القاصص للفرشة بالكامل
    - color_layers (related CuttingSpreadLayer): الألوان وعدد الراقات داخل هذه الفرشة
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="cutting_records", verbose_name="الموديل")
    spread_number = models.IntegerField(default=1, verbose_name="رقم الفرشة")
    part_type = models.CharField(max_length=100, default='shirt', verbose_name="نوع القطعة")
    routing_group = models.ForeignKey(
        ModelRoutingGroup,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='cutting_records',
        verbose_name="مجموعة خط السير",
    )
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='cutting_records',
        verbose_name="قطعة خط السير المنفردة",
    )
    # فرشة "قصة / جزء فرعي" (مثل قصة الأورنج أو الكم): تُستهلك قماشها وتُحسب أوزانها،
    # لكنها لا تُجمع على عدد القطع المقصوصة للقطعة الأساسية.
    is_sub_cut = models.BooleanField(default=False, verbose_name="قصة / جزء فرعي (لا تُجمع على عدد القطع)")
    sub_cut_label = models.CharField(max_length=150, blank=True, default='', verbose_name="اسم القصة / الجزء الفرعي")
    spreader_name = models.CharField(max_length=150, blank=True, default='', verbose_name="اسم الفَرّاش (من قام بالفرش)")
    cutter_name = models.CharField(max_length=150, verbose_name="اسم المقصدار / القاصص")
    fabric_color = models.CharField(max_length=255, blank=True, default='', verbose_name="ملخص ألوان الفرشة")
    pieces_per_layer = models.IntegerField(default=0, verbose_name="عدد القطع في الراق")
    pieces_count = models.IntegerField(default=0, verbose_name="عدد القطع المقصوصة (الراقات × قطع الراق)")
    layers_count = models.IntegerField(default=0, verbose_name="إجمالي عدد الراقات بالفرشة")
    layer_weight = models.FloatField(default=0.0, verbose_name="إجمالي وزن الراق (كجم)")
    shade_degree = models.CharField(max_length=100, blank=True, null=True, default='', verbose_name="درجة الصبغة")
    notes = models.TextField(blank=True, null=True, default='', verbose_name="ملاحظات الفرشة والقص")
    created_at_str = models.CharField(max_length=100, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('cut')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"فرشة #{self.spread_number} - {self.model.model_code} (فرش: {self.spreader_name} | قص: {self.cutter_name})"


class CuttingSpreadLayer(models.Model):
    """
    Individual color and layers entry inside a Cutting Spread (CuttingRecord).
    For example: 50 layers Red, 40 layers Green inside the same spread.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    spread = models.ForeignKey(CuttingRecord, on_delete=models.CASCADE, related_name="color_layers", verbose_name="الفرشة")
    color_name = models.CharField(max_length=150, verbose_name="اللون / القطعة")
    layers_count = models.IntegerField(default=0, verbose_name="عدد الراقات")
    layer_weight = models.FloatField(default=0.0, blank=True, verbose_name="الوزن (كجم)")
    pieces_count = models.IntegerField(default=0, blank=True, verbose_name="القطع الناتجة")
    shade_degree = models.CharField(max_length=100, blank=True, default='', verbose_name="درجة الصبغة")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات اللون")

    class Meta:
        ordering = ['id']

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('lay')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.color_name}: {self.layers_count} راق"


CUTTING_DISPOSITION_TYPE_CHOICES = [
    ('trims_details', 'تفاصيل وملحقات الموديل'),
    ('cutting_waste', 'هالك قص / بواقي'),
]
CUTTING_DISPOSITION_TYPE_LABELS = dict(CUTTING_DISPOSITION_TYPE_CHOICES)


class CuttingFabricDisposition(models.Model):
    """
    إقفال متبقي القماش المصروف للقص (بدون استرداد لرصيد المخزن):
    - trims_details: تخصيص لتفاصيل/ملحقات الموديل (شرايط، بييه، كول، أساور، جيوب)
    - cutting_waste: إقفال كهالك قص / بواقي
    """
    DISPOSITION_TYPE_CHOICES = CUTTING_DISPOSITION_TYPE_CHOICES

    model = models.ForeignKey(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='fabric_dispositions',
        verbose_name="الموديل",
    )
    fabric_color = models.ForeignKey(
        FabricColor,
        on_delete=models.PROTECT,
        related_name='cutting_dispositions',
        verbose_name="لون القماش",
    )
    disposition_type = models.CharField(
        max_length=32,
        choices=DISPOSITION_TYPE_CHOICES,
        db_index=True,
        verbose_name="نوع الإقفال",
    )
    weight_kg = models.DecimalField(
        max_digits=10,
        decimal_places=3,
        verbose_name="الوزن (كجم)",
    )
    note = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    created_by = models.CharField(max_length=150, blank=True, default='', verbose_name="بواسطة")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاريخ التسجيل")

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "إقفال متبقي قص"
        verbose_name_plural = "إقفالات متبقي القص"

    def __str__(self):
        return f"{self.model.model_code} — {self.fabric_color.color_code} ({self.get_disposition_type_display()}: {self.weight_kg})"


class QCRecord(models.Model):
    """
    Quality Control & Sorting Record per (Model + Stage + Color + Size) Matrix cell.
    Stores counted_pieces (good_qty) and defect_pieces (defect_qty) for each intersection
    of Color and Size across all three stages: before_print, after_print, after_sewing.
    """
    STAGE_TYPES = [
        ('before_print', 'العد قبل الطباعة'),
        ('after_print', 'العد بعد الطباعة'),
        ('after_sewing', 'العد بعد المكن'),
    ]
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="qc_records")
    stage = models.CharField(max_length=30, choices=STAGE_TYPES, default='before_print', verbose_name="مرحلة العد والفرز")
    part_type = models.CharField(max_length=20, choices=PART_TYPE_CHOICES, default='shirt', verbose_name="نوع القطعة")
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='qc_records',
        verbose_name="قطعة خط السير",
    )
    routing_step_index = models.PositiveIntegerField(null=True, blank=True, verbose_name="رقم خطوة خط السير")
    cycle_number = models.PositiveIntegerField(default=1, verbose_name="رقم الدورة")
    color_name = models.CharField(max_length=150, blank=True, default='', verbose_name="اللون")
    size = models.CharField(max_length=50, blank=True, default='', verbose_name="المقاس")
    pieces_cut = models.IntegerField(default=0, verbose_name="القطع المقصوصة")
    counted_pieces = models.IntegerField(default=0, verbose_name="العدد الفعلي السليم")
    defect_pieces = models.IntegerField(default=0, verbose_name="عدد الهوالك والعيوب")
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات الجودة")
    checked_by = models.CharField(max_length=150, verbose_name="مسؤول الفرز")
    created_at_str = models.CharField(max_length=100, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        constraints = [
            models.UniqueConstraint(
                fields=['model', 'stage', 'part_type', 'color_name', 'size'],
                condition=models.Q(routing_piece__isnull=True),
                name='uniq_qc_record_cell',
            ),
            models.UniqueConstraint(
                fields=['model', 'stage', 'routing_piece', 'routing_step_index', 'cycle_number', 'color_name', 'size'],
                condition=models.Q(routing_piece__isnull=False),
                name='uniq_qc_record_cell_routing',
            ),
        ]

    def save(self, *args, **kwargs):
        if self.color_name is None:
            self.color_name = ''
        if self.size is None:
            self.size = ''
        if not self.client_id:
            self.client_id = generate_client_id('qc')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.model.model_code} [{self.stage}] - {self.color_name} / {self.size} (سليم: {self.counted_pieces}, تالف: {self.defect_pieces})"


class PrintDispatch(models.Model):
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="dispatches")
    print_house = models.CharField(max_length=200, verbose_name="اسم المطبعة")
    # الربط الاختياري بسجل الورشة المسجل (يُبقى الاسم النصي أعلاه كما هو للتوافقية).
    workshop = models.ForeignKey(Workshop, on_delete=models.SET_NULL, null=True, blank=True, related_name="+", verbose_name="الورشة المسجلة")
    # نوع القطعة المرسلة للمطبعة (تيشرت / بنطلون / جاكيت / قطعة واحدة) لمطابقة تقسيم الموديل
    piece_type = models.CharField(max_length=20, choices=PART_TYPE_CHOICES, default='shirt', verbose_name="نوع القطعة")
    piece_label = models.CharField(max_length=100, blank=True, null=True, verbose_name="مسمى القطعة")
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='print_dispatches',
        verbose_name="قطعة خط السير",
    )
    routing_step_index = models.PositiveIntegerField(null=True, blank=True, verbose_name="رقم خطوة خط السير")
    cycle_number = models.PositiveIntegerField(default=1, verbose_name="رقم الدورة")
    pieces_count = models.IntegerField(default=0, verbose_name="عدد القطع المرسلة")
    # الاستلام الجزئي على دفعات: الكمية المستلمة فعلياً وسجل كل دفعة.
    received_pieces = models.IntegerField(default=0, verbose_name="عدد القطع المستلمة فعلياً")
    receive_history = models.JSONField(default=list, blank=True, verbose_name="سجل دفعات الاستلام")
    print_type = models.CharField(max_length=100, default="سلك سكرين مائي", verbose_name="نوع الطباعة")
    print_location = models.CharField(max_length=200, blank=True, default='', verbose_name="مكان الطباعة (صدر / ظهر / كم / تطريز)")
    print_details = models.TextField(blank=True, null=True, verbose_name="تفاصيل الطباعة")
    cost_per_piece = models.DecimalField(max_digits=10, decimal_places=2, default=0.0, verbose_name="سعر الطباعة للقطعة")
    dispatch_date = models.DateField(auto_now_add=True, verbose_name="تاريخ الإرسال")
    dispatched_at_str = models.CharField(max_length=100, blank=True, null=True)
    expected_delivery_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام المتوقع")
    status = models.CharField(max_length=50, default="مرسل للمطبعة", verbose_name="الحالة")
    received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام")
    received_at_str = models.CharField(max_length=100, blank=True, null=True)
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات التشغيل")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']

    @property
    def is_overdue(self):
        if self.status not in ('تم الاستلام', 'تم الاستلام بالمصنع') and self.expected_delivery_date:
            return self.expected_delivery_date < date.today()
        return False

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('disp')
        super().save(*args, **kwargs)


class SewingDispatch(models.Model):
    PIECE_CHOICES = [
        ('shirt', 'تيشرت'),
        ('pants', 'بنطلون'),
        ('jacket', 'جاكيت'),
        ('single', 'قطعة واحدة / كامل'),
    ]
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, related_name="sewing_dispatches")
    piece_type = models.CharField(max_length=100, default='shirt', verbose_name="نوع القطعة")
    piece_label = models.CharField(max_length=100, blank=True, null=True, verbose_name="مسمى القطعة")
    routing_group = models.ForeignKey(
        ModelRoutingGroup,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='sewing_dispatches',
        verbose_name="مجموعة خط السير",
    )
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='sewing_dispatches',
        verbose_name="قطعة خط السير المنفردة",
    )
    workshop_name = models.CharField(max_length=200, verbose_name="اسم ورشة المكن / الخياطة")
    # الربط الاختياري بسجل الورشة المسجل (يُبقى الاسم النصي أعلاه كما هو للتوافقية).
    workshop = models.ForeignKey(Workshop, on_delete=models.SET_NULL, null=True, blank=True, related_name="+", verbose_name="الورشة المسجلة")
    pieces_count = models.IntegerField(default=0, verbose_name="القطع المسلمة للورشة")
    # الاستلام الجزئي على دفعات: الكمية المستلمة فعلياً وسجل كل دفعة.
    received_pieces = models.IntegerField(default=0, verbose_name="عدد القطع المستلمة فعلياً")
    receive_history = models.JSONField(default=list, blank=True, verbose_name="سجل دفعات الاستلام")
    dispatched_date = models.DateField(auto_now_add=True, verbose_name="تاريخ الخروج للورشة")
    dispatched_at_str = models.CharField(max_length=100, blank=True, null=True)
    expected_delivery_date = models.DateField(verbose_name="تاريخ الاستلام المتوقع")
    status = models.CharField(max_length=50, default="في ورشة المكن", verbose_name="الحالة")
    received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام الفعلي")
    received_at_str = models.CharField(max_length=100, blank=True, null=True)
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات التشغيل")
    # سعر تشغيل القطعة في ورشة المكن (بيانات مالية محمية بصلاحية مستقلة).
    cost_per_piece = models.DecimalField(
        max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر تشغيل القطعة"
    )
    total_cost = models.DecimalField(
        max_digits=14, decimal_places=2, default=0.0, verbose_name="إجمالي تكلفة التشغيل"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']

    @property
    def is_overdue(self):
        if self.status != 'تم الاستلام' and self.expected_delivery_date:
            return self.expected_delivery_date < date.today()
        return False

    def get_piece_type_display(self):
        return dict(self.PIECE_CHOICES).get(self.piece_type, self.piece_type or '')

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('sew-disp')
        super().save(*args, **kwargs)

    def __str__(self):
        label = self.piece_label or self.get_piece_type_display()
        return f"خياطة {self.model.model_code} [{label}] - ورشة {self.workshop_name}"


class AppNotification(models.Model):
    URGENCY_CHOICES = [
        ('critical', 'حرج'),
        ('overdue', 'متأخر عن موعد الاستلام'),
        ('today', 'موعد الاستلام اليوم'),
        ('tomorrow', 'موعد الاستلام غداً'),
    ]
    STAGE_CHOICES = [
        ('printing', 'المطابع والتطريز'),
        ('sewing', 'ورش المكن والخياطة'),
        ('finishing', 'قسم التشطيب'),
        ('ironing', 'قسم المكواة'),
        ('packaging', 'قسم التعبئة والتغليف'),
        ('dest', 'قسم الدَست'),
        ('materials', 'خامات التشغيل'),
        ('tasks', 'قائمة المهام'),
        ('material_anomaly', 'رقابة الخامات والانحرافات'),
    ]

    user = models.ForeignKey(
        UserProfile, on_delete=models.CASCADE, null=True, blank=True,
        related_name="app_notifications", verbose_name="المستخدم",
    )
    notification_key = models.CharField(
        max_length=255, blank=True, default='', db_index=True, verbose_name="مفتاح التنبيه",
    )
    title = models.CharField(max_length=255, blank=True, default='', verbose_name="عنوان التنبيه")
    message = models.TextField(blank=True, default='', verbose_name="نص الإشعار")
    urgency = models.CharField(max_length=20, choices=URGENCY_CHOICES, default='today', verbose_name="مستوى الأهمية")
    stage = models.CharField(max_length=20, choices=STAGE_CHOICES, default='printing', verbose_name="المرحلة")
    model = models.ForeignKey(ModelItem, on_delete=models.CASCADE, null=True, blank=True, related_name="notifications")
    target_name = models.CharField(max_length=200, blank=True, default='', verbose_name="اسم الجهة (المطبعة أو الورشة)")
    expected_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام المتوقع")
    is_read = models.BooleanField(default=False, verbose_name="تمت القراءة")
    is_dismissed = models.BooleanField(default=False, db_index=True, verbose_name="تم الإخفاء / المسح")
    snoozed_until = models.DateTimeField(blank=True, null=True, verbose_name="مؤجل حتى")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-urgency', 'expected_date']
        constraints = [
            models.UniqueConstraint(
                fields=['user', 'notification_key'],
                condition=models.Q(user__isnull=False) & ~models.Q(notification_key=''),
                name='uniq_app_notification_user_key',
            ),
        ]

    def __str__(self):
        code = self.model.model_code if self.model else self.notification_key
        return f"[{self.urgency}] {self.title or self.notification_key} - {code}"


class InternalMessage(models.Model):
    """
    Internal direct messaging system between system users.
    Controlled by can_send_messages permission.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    sender = models.ForeignKey(UserProfile, on_delete=models.CASCADE, related_name="sent_messages", verbose_name="المرسل")
    receiver = models.ForeignKey(UserProfile, on_delete=models.CASCADE, related_name="received_messages", verbose_name="المستلم")
    content = models.TextField(verbose_name="نص الرسالة")
    is_read = models.BooleanField(default=False, verbose_name="مقروءة")
    created_at_str = models.CharField(max_length=100, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاريخ ووقت الإرسال")

    class Meta:
        ordering = ['created_at', 'id']

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('msg')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"من {self.sender.real_name} إلى {self.receiver.real_name}: {self.content[:30]}"


class AuditLog(models.Model):
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    user_id_ref = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="معرف المستخدم")
    user_name = models.CharField(max_length=200, db_index=True, verbose_name="اسم المستخدم")
    user_full_name = models.CharField(max_length=200, blank=True, default='', verbose_name="الاسم الكامل للمستخدم")
    section = models.CharField(max_length=120, blank=True, default='', db_index=True, verbose_name="القسم")
    action_type = models.CharField(max_length=40, blank=True, default='', db_index=True, verbose_name="نوع الإجراء")
    action = models.CharField(max_length=150, verbose_name="الإجراء")
    target_name = models.CharField(max_length=255, blank=True, default='', verbose_name="العنصر المتأثر")
    details = models.TextField(verbose_name="التفاصيل")
    changes = models.JSONField(default=list, blank=True, verbose_name="التغييرات التفصيلية")
    ip_address = models.CharField(max_length=60, default='127.0.0.1', verbose_name="عنوان IP")
    timestamp = models.CharField(max_length=100, blank=True, default='', verbose_name="التاريخ والوقت")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            models.Index(fields=['section', 'action_type'], name='audit_section_action_idx'),
            models.Index(fields=['timestamp'], name='audit_timestamp_idx'),
        ]

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('log')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"[{self.action}] {self.user_name}: {self.details[:40]}"


class ModelStageRollbackLog(models.Model):
    """سجل دائم وموثّق لعمليات التراجع عن مراحل الموديلات (History / Undo — لا يُحذف أبداً)."""
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stage_rollback_logs',
        verbose_name="الموديل",
    )
    model_code = models.CharField(max_length=100, db_index=True, verbose_name="كود الموديل")
    from_stage = models.CharField(max_length=50, verbose_name="المرحلة السابقة")
    to_stage = models.CharField(max_length=50, verbose_name="المرحلة المستهدفة")
    reason = models.TextField(verbose_name="سبب التراجع")
    performed_by = models.CharField(max_length=200, default='', verbose_name="تم التنفيذ بواسطة")
    deleted_records_snapshot = models.JSONField(
        default=dict,
        blank=True,
        verbose_name="نسخة السجلات والأعداد المتراجع عنها",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="توقيت التراجع")

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "سجل تراجع مرحلة موديل"
        verbose_name_plural = "سجلات تراجع مراحل الموديلات"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('rblk')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"تراجع {self.model_code}: {self.from_stage} -> {self.to_stage}"


# ---------------------------------------------------------------------------
# Assembly & Packaging (الأسمبلي والأمبالاج)
# ---------------------------------------------------------------------------
# Post-sewing life cycle (no piece counts required):
#   packaging requirements (photo + printed cards) → finishing → ironing
#   → packaging → dest (final packing/labeling), then production warehouse.
# ---------------------------------------------------------------------------

PACKAGING_STEP_CHOICES = [
    ('sent_to_photo', 'إرسال عينة للتصوير'),
    ('received_from_photo', 'استلام الصور من المصور'),
    ('sent_to_print_cards', 'إرسال الصور للمطبعة'),
    ('received_printed_cards', 'استلام الورق المطبوع من المطبعة'),
]

PACKAGING_STEP_ORDER = [key for key, _label in PACKAGING_STEP_CHOICES]

PACKAGING_STEP_LABELS = dict(PACKAGING_STEP_CHOICES)

ASSEMBLY_STAGE_CHOICES = [
    ('ironing', 'قسم المكواة'),
    ('packaging', 'قسم التعبئة والتغليف'),
    ('dest', 'قسم الدَست'),
]

ASSEMBLY_STAGE_KEYS = [key for key, _label in ASSEMBLY_STAGE_CHOICES]

ASSEMBLY_STAGE_LABELS = dict(ASSEMBLY_STAGE_CHOICES)


class PackagingRequirement(models.Model):
    """
    متطلبات الأمبالاج (الأكياس/الكروت) لموديل واحد:
    إرسال عينة للتصوير → استلام الصور → إرسال الصور للمطبعة → استلام الورق المطبوع.
    على مستوى الموديل بالكامل (لا يوجد تقسيم حسب القطع ولا أعداد قطع).
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.OneToOneField(
        ModelItem, on_delete=models.CASCADE, related_name='packaging_requirement', verbose_name="الموديل"
    )
    sent_to_photo_date = models.DateField(blank=True, null=True, verbose_name="تاريخ إرسال العينة للتصوير")
    received_from_photo_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام الصور من المصور")
    sent_to_print_cards_date = models.DateField(blank=True, null=True, verbose_name="تاريخ إرسال الصور للمطبعة")
    received_printed_cards_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام الورق المطبوع")
    photography_sent_qty = models.IntegerField(default=0, verbose_name="عدد قطع العينة المرسلة للتصوير")
    photography_received_qty = models.IntegerField(default=0, verbose_name="عدد قطع العينة المستلمة من التصوير")
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات الأمبالاج")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']

    @property
    def missing_steps(self) -> list:
        """Arabic labels of the packaging steps that are still missing, in order."""
        missing = []
        for key in PACKAGING_STEP_ORDER:
            if not getattr(self, f"{key}_date", None):
                missing.append(PACKAGING_STEP_LABELS[key])
        return missing

    @property
    def is_complete(self) -> bool:
        return len(self.missing_steps) == 0

    @property
    def photography_outstanding_qty(self) -> int:
        """القطع التي ما زالت في التصوير (مرسلة ولم تُستلم) - خصم مؤقت."""
        return max(0, int(self.photography_sent_qty or 0) - int(self.photography_received_qty or 0))

    @property
    def photography_shortage(self) -> int:
        """
        عجز في قطع العينة: يُحتسب فقط بعد استلام الصور من المصور ومع ذلك
        ما زالت هناك قطع مرسلة ولم تُستلم (لم تُرجع للخط الإنتاجي).
        """
        if not self.received_from_photo_date:
            return 0
        return self.photography_outstanding_qty

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pack-req')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"متطلبات أمبالاج {self.model.model_code} - {'مكتملة' if self.is_complete else 'غير مكتملة'}"


SECONDARY_REQ_STATUS_CHOICES = [
    ('not_started', 'لم يبدأ'),
    ('in_progress', 'قيد التنفيذ'),
    ('received', 'تم الاستلام'),
]
SECONDARY_REQ_STATUS_KEYS = [key for key, _label in SECONDARY_REQ_STATUS_CHOICES]
SECONDARY_REQ_STATUS_LABELS = dict(SECONDARY_REQ_STATUS_CHOICES)


class ModelSecondaryRequirement(models.Model):
    """
    المتطلبات الثانوية للموديل (مستقلة عن الأسمبلي والأمبالاج):
      1. التصوير (خروج العينات للتصوير)
      2. الباركود (طباعة وتسليم الباركود)
      3. الكروت (تجهيز ولصق الباركود على الكروت — عمال)
    ترتبط 1-1 بـ ModelItem وتُزامن تلقائياً مع PackagingRequirement وجاهزية الموديلات.
    (تُبقى أعمدة photo_paper_* القديمة في قاعدة البيانات للتوافق دون استخدام أو اشتراطها للاكتمال.)
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.OneToOneField(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='secondary_requirement',
        verbose_name="الموديل",
    )

    # 1. التصوير (خروج العينات للتصوير)
    photo_status = models.CharField(
        max_length=20, choices=SECONDARY_REQ_STATUS_CHOICES, default='not_started', verbose_name="حالة التصوير"
    )
    photo_sent_qty = models.IntegerField(default=0, verbose_name="عدد القطع الخارجة للتصوير")
    photo_studio_name = models.CharField(max_length=200, blank=True, default='', verbose_name="اسم المصور / الاستوديو")
    photo_sent_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الخروج للتصوير")
    photo_received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام من التصوير")
    photo_received_qty = models.IntegerField(default=0, verbose_name="العدد المستلم من التصوير")
    photo_notes = models.TextField(blank=True, default='', verbose_name="ملاحظات التصوير")

    # 2. ورق التصوير (طباعة صور الموديل)
    photo_paper_status = models.CharField(
        max_length=20, choices=SECONDARY_REQ_STATUS_CHOICES, default='not_started', verbose_name="حالة ورق التصوير"
    )
    photo_paper_printer_name = models.CharField(max_length=200, blank=True, default='', verbose_name="اسم المطبعة / الجهة (ورق التصوير)")
    photo_paper_requested_qty = models.IntegerField(default=0, verbose_name="العدد المطلوب/المرسل (ورق التصوير)")
    photo_paper_sent_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الإرسال لطباعة الورق")
    photo_paper_received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام ورق التصوير")
    photo_paper_received_qty = models.IntegerField(default=0, verbose_name="العدد المستلم (ورق التصوير)")
    photo_paper_notes = models.TextField(blank=True, default='', verbose_name="ملاحظات ورق التصوير")

    # 3. الباركود (طباعة استيكر الباركود)
    barcode_status = models.CharField(
        max_length=20, choices=SECONDARY_REQ_STATUS_CHOICES, default='not_started', verbose_name="حالة الباركود"
    )
    barcode_requested_qty = models.IntegerField(default=0, verbose_name="العدد المطلوب/المطبوع (الباركود)")
    barcode_ordered_date = models.DateField(blank=True, null=True, verbose_name="تاريخ طلب/طباعة الباركود")
    barcode_received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام الباركود")
    barcode_notes = models.TextField(blank=True, default='', verbose_name="ملاحظات الباركود")

    # 4. الكروت (طباعة وتجهيز كروت الموديل)
    cards_status = models.CharField(
        max_length=20, choices=SECONDARY_REQ_STATUS_CHOICES, default='not_started', verbose_name="حالة الكروت"
    )
    cards_printer_name = models.CharField(max_length=200, blank=True, default='', verbose_name="اسم المطبعة / الجهة (الكروت)")
    cards_requested_qty = models.IntegerField(default=0, verbose_name="العدد المطلوب/المطبوع (الكروت)")
    cards_ordered_date = models.DateField(blank=True, null=True, verbose_name="تاريخ طلب الكروت")
    cards_received_date = models.DateField(blank=True, null=True, verbose_name="تاريخ استلام الكروت")
    cards_received_qty = models.IntegerField(default=0, verbose_name="العدد المستلم (الكروت)")
    cards_notes = models.TextField(blank=True, default='', verbose_name="ملاحظات الكروت")

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']
        verbose_name = "متطلبات ثانوية للموديل"
        verbose_name_plural = "المتطلبات الثانوية للموديلات"

    @property
    def photo_outstanding_qty(self) -> int:
        return max(0, int(self.photo_sent_qty or 0) - int(self.photo_received_qty or 0))

    @property
    def photo_shortage(self) -> int:
        if self.photo_status != 'received' and not self.photo_received_date:
            return 0
        return self.photo_outstanding_qty

    @property
    def is_all_complete(self) -> bool:
        return (
            self.photo_status == 'received'
            and self.cards_status == 'received'
        )

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('secreq')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"المتطلبات الثانوية للموديل {self.model.model_code}"


def _safe_nonneg_int(value) -> int:
    if isinstance(value, bool) or value in (None, ''):
        return 0
    try:
        n = int(round(float(value)))
    except (TypeError, ValueError):
        return 0
    return max(0, n)


def normalize_finishing_defects_matrix(raw):
    """
    ينظّف ويحقق من صحة مصفوفة جدول التصاليح والهوالك والعواجز (لون × مقاس)
    ويعيد (cleaned_matrix, total_repairs, total_scrap, total_shortages).
    """
    if not isinstance(raw, dict):
        return {}, 0, 0, 0

    cleaned_cells = {}
    total_repairs = 0
    total_scrap = 0
    raw_cells = raw.get('cells')
    if isinstance(raw_cells, dict):
        for color_key, size_map in raw_cells.items():
            clean_color = str(color_key or '').strip()[:120]
            if not clean_color or not isinstance(size_map, dict):
                continue
            cleaned_sizes = {}
            for size_key, entry in size_map.items():
                clean_size = str(size_key or '').strip()[:60]
                if not clean_size or not isinstance(entry, dict):
                    continue
                repairs = _safe_nonneg_int(entry.get('repairs'))
                scrap = _safe_nonneg_int(entry.get('scrap'))
                if repairs > 0 or scrap > 0:
                    cleaned_sizes[clean_size] = {'repairs': repairs, 'scrap': scrap}
                    total_repairs += repairs
                    total_scrap += scrap
            if cleaned_sizes:
                cleaned_cells[clean_color] = cleaned_sizes

    cleaned_shortages = {}
    total_shortages = 0
    raw_shortages = raw.get('shortages')
    if isinstance(raw_shortages, dict):
        for size_key, val in raw_shortages.items():
            clean_size = str(size_key or '').strip()[:60]
            if not clean_size:
                continue
            cnt = _safe_nonneg_int(val)
            if cnt > 0:
                cleaned_shortages[clean_size] = cnt
                total_shortages += cnt

    cleaned = {}
    raw_colors = raw.get('colors')
    if isinstance(raw_colors, list):
        colors_list = [str(c or '').strip()[:120] for c in raw_colors if str(c or '').strip()]
        if colors_list:
            cleaned['colors'] = colors_list
    raw_sizes = raw.get('sizes')
    if isinstance(raw_sizes, list):
        sizes_list = [str(s or '').strip()[:60] for s in raw_sizes if str(s or '').strip()]
        if sizes_list:
            cleaned['sizes'] = sizes_list
    if cleaned_cells:
        cleaned['cells'] = cleaned_cells
    if cleaned_shortages:
        cleaned['shortages'] = cleaned_shortages

    return cleaned, total_repairs, total_scrap, total_shortages


_VAR_DIGIT_TRANS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')


def _clean_latin_key(value, max_len=120):
    return str(value or '').translate(_VAR_DIGIT_TRANS).strip()[:max_len]


def _safe_optional_nonneg_int(value):
    if value is None or isinstance(value, bool):
        return None
    raw = str(value).translate(_VAR_DIGIT_TRANS).strip()
    if raw == '':
        return None
    try:
        n = int(round(float(raw)))
    except (TypeError, ValueError):
        return None
    return max(0, n)


def normalize_packaging_variance_matrix(raw, expected_sets_map=None):
    """
    ينظّف ويحقق من صحة مصفوفة فروق وبواقي التعبئة والتغليف (لون × مقاس)
    ويعيد (cleaned_matrix, total_packed_sets, total_actual_leftover, total_variance_diff).
    """
    if not isinstance(raw, dict):
        return {}, 0, 0, 0

    norm_exp_map = {}
    if isinstance(expected_sets_map, dict):
        for k, v in expected_sets_map.items():
            if isinstance(k, tuple) and len(k) == 2:
                ck = _clean_latin_key(k[0], 120).lower()
                sk = _clean_latin_key(k[1], 60).lower()
                if ck and sk:
                    norm_exp_map[(ck, sk)] = _safe_nonneg_int(v)

    cleaned_cells = {}
    total_packed_sets = 0
    total_actual_leftover = 0
    total_variance_diff = 0

    raw_cells = raw.get('cells')
    if isinstance(raw_cells, dict):
        for color_key, size_map in raw_cells.items():
            clean_color = _clean_latin_key(color_key, 120)
            if not clean_color or not isinstance(size_map, dict):
                continue
            cleaned_sizes = {}
            for size_key, entry in size_map.items():
                clean_size = _clean_latin_key(size_key, 60)
                if not clean_size or not isinstance(entry, dict):
                    continue

                raw_packed = entry.get('packed_sets') if 'packed_sets' in entry else entry.get('packedSets')
                packed_sets = _safe_optional_nonneg_int(raw_packed)

                cleaned_leftovers = {}
                raw_leftovers = entry.get('leftovers')
                if isinstance(raw_leftovers, dict):
                    for part_k, l_val in raw_leftovers.items():
                        clean_pk = _clean_latin_key(part_k, 60)
                        if not clean_pk:
                            continue
                        cnt = _safe_nonneg_int(l_val)
                        if cnt > 0:
                            cleaned_leftovers[clean_pk] = cnt

                cell_leftover_sum = sum(cleaned_leftovers.values())
                raw_actual_leftover = (
                    entry.get('actual_leftover')
                    if 'actual_leftover' in entry
                    else entry.get('actualLeftover')
                )
                fallback_leftover = _safe_nonneg_int(raw_actual_leftover) if cell_leftover_sum == 0 else 0
                if fallback_leftover > 0:
                    cell_leftover_sum = fallback_leftover

                if packed_sets is None and cell_leftover_sum == 0:
                    continue

                lookup_key = (clean_color.lower(), clean_size.lower())
                if lookup_key in norm_exp_map:
                    cell_expected = norm_exp_map[lookup_key]
                else:
                    raw_exp = entry.get('expected_sets') if 'expected_sets' in entry else entry.get('expectedSets')
                    cell_expected = _safe_nonneg_int(raw_exp)

                cell_out = {}
                if packed_sets is not None:
                    cell_out['packed_sets'] = packed_sets
                    total_packed_sets += packed_sets
                    total_variance_diff += (packed_sets - cell_expected)
                if cleaned_leftovers:
                    cell_out['leftovers'] = cleaned_leftovers
                elif fallback_leftover > 0:
                    cell_out['actual_leftover'] = fallback_leftover
                total_actual_leftover += cell_leftover_sum
                if cell_expected > 0 or packed_sets is not None:
                    cell_out['expected_sets'] = cell_expected

                cleaned_sizes[clean_size] = cell_out
            if cleaned_sizes:
                cleaned_cells[clean_color] = cleaned_sizes

    cleaned = {}
    raw_colors = raw.get('colors')
    if isinstance(raw_colors, list):
        colors_list = [_clean_latin_key(c, 120) for c in raw_colors if _clean_latin_key(c, 120)]
        if colors_list:
            cleaned['colors'] = colors_list
    raw_sizes = raw.get('sizes')
    if isinstance(raw_sizes, list):
        sizes_list = [_clean_latin_key(s, 60) for s in raw_sizes if _clean_latin_key(s, 60)]
        if sizes_list:
            cleaned['sizes'] = sizes_list
    raw_parts = raw.get('parts')
    if isinstance(raw_parts, list):
        parts_list = []
        for p in raw_parts:
            if isinstance(p, dict):
                pk = _clean_latin_key(p.get('key'), 60)
                pl = _clean_latin_key(p.get('label'), 100)
                if pk:
                    parts_list.append({'key': pk, 'label': pl or pk})
        if parts_list:
            cleaned['parts'] = parts_list
    if cleaned_cells:
        cleaned['cells'] = cleaned_cells

    return cleaned, total_packed_sets, total_actual_leftover, total_variance_diff


class FinishingRecord(models.Model):
    """
    قسم التشطيب (Finishing) — يسجل دخول وخروج كل قطعة/مجموعة من الموديل
    (تيشرت / بنطلون / جاكيت / قطعة واحدة أو وحدات خط السير الديناميكي) مع تتبع عدد القطع
    وسجل الإنتاج اليومي للعمال.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(
        ModelItem, on_delete=models.CASCADE, related_name='finishing_records', verbose_name="الموديل"
    )
    part_type = models.CharField(max_length=100, default='shirt', verbose_name="نوع القطعة")
    piece_label = models.CharField(max_length=100, blank=True, null=True, verbose_name="مسمى القطعة")
    routing_group = models.ForeignKey(
        ModelRoutingGroup,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='finishing_records',
        verbose_name="مجموعة خط السير",
    )
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='finishing_records',
        verbose_name="قطعة خط السير المنفردة",
    )
    pieces_count = models.PositiveIntegerField(
        default=0, verbose_name="عدد القطع المسلمة للتشطيب"
    )
    daily_log_reminder_enabled = models.BooleanField(
        default=True, verbose_name="تفعيل تذكير تسجيل الإنتاج اليومي"
    )
    vendor_name = models.CharField(max_length=150, blank=True, default='', verbose_name="الجهة / ورشة التشطيب")
    # الربط الاختياري بسجل الورشة المسجل (يُبقى الاسم النصي أعلاه كما هو للتوافقية).
    workshop = models.ForeignKey(Workshop, on_delete=models.SET_NULL, null=True, blank=True, related_name="+", verbose_name="الورشة المسجلة")
    entry_date = models.DateField(blank=True, null=True, verbose_name="تاريخ دخول التشطيب")
    expected_exit_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الخروج المتوقع")
    actual_exit_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الاستلام الفعلي")
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات التشطيب")
    # مصفوفة جدول التصاليح والهوالك والعواجز لكل (لون × مقاس) + الإجماليات المحسوبة تلقائياً
    defects_matrix = models.JSONField(
        default=dict, blank=True, verbose_name="مصفوفة التصاليح والهوالك والعواجز"
    )
    total_repairs = models.PositiveIntegerField(default=0, verbose_name="إجمالي التصاليح")
    total_scrap = models.PositiveIntegerField(default=0, verbose_name="إجمالي الهوالك")
    total_shortages = models.PositiveIntegerField(default=0, verbose_name="إجمالي العواجز")
    # سعر تشطيب القطعة (بيانات مالية محمية بصلاحية مستقلة).
    cost_per_piece = models.DecimalField(
        max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر تشطيب القطعة"
    )
    total_cost = models.DecimalField(
        max_digits=14, decimal_places=2, default=0.0, verbose_name="إجمالي تكلفة التشطيب"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        unique_together = ('model', 'part_type')

    def get_part_type_display(self):
        return dict(PART_TYPE_CHOICES).get(self.part_type, self.part_type or '')

    @property
    def is_received(self) -> bool:
        return bool(self.actual_exit_date)

    @property
    def is_overdue(self) -> bool:
        if not self.actual_exit_date and self.expected_exit_date:
            return self.expected_exit_date < date.today()
        return False

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('finish')
        if not self.piece_label:
            self.piece_label = dict(PART_TYPE_CHOICES).get(self.part_type, self.part_type or '')[:100]
        cleaned_matrix, t_repairs, t_scrap, t_shortages = normalize_finishing_defects_matrix(
            self.defects_matrix
        )
        self.defects_matrix = cleaned_matrix
        self.total_repairs = t_repairs
        self.total_scrap = t_scrap
        self.total_shortages = t_shortages
        super().save(*args, **kwargs)

    def __str__(self):
        return f"تشطيب {self.model.model_code} [{self.piece_label or self.part_type}]"


class FinishingDailyProductionEntry(models.Model):
    """
    صف تسجيل إنتاج يومي لعامل واحد داخل قسم التشطيب في يوم محدد.
    يُحسب «العدد» تلقائياً من مصفوفة (اللون × المقاس) مع إمكانية التعديل اليدوي.
    """
    finishing_record = models.ForeignKey(
        FinishingRecord,
        on_delete=models.CASCADE,
        related_name='daily_production_entries',
        verbose_name="سجل التشطيب",
    )
    work_date = models.DateField(db_index=True, verbose_name="تاريخ اليوم")
    employee = models.ForeignKey(
        'HREmployee',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='finishing_daily_entries',
        verbose_name="الموظف",
    )
    worker_name = models.CharField(max_length=150, verbose_name="اسم العامل")
    color_name = models.CharField(max_length=120, blank=True, default='', verbose_name="اللون")
    size_name = models.CharField(max_length=60, blank=True, default='', verbose_name="المقاس")
    quantity = models.PositiveIntegerField(default=0, verbose_name="العدد")
    is_quantity_manual = models.BooleanField(default=False, verbose_name="تم تعديل العدد يدوياً")
    stage_task = models.CharField(max_length=160, blank=True, default='', verbose_name="المرحلة")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="الترتيب")
    updated_by = models.CharField(max_length=150, blank=True, default='', verbose_name="آخر تعديل بواسطة")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['work_date', 'sort_order', 'id']
        indexes = [
            models.Index(fields=['finishing_record', 'work_date'], name='fin_daily_rec_date_idx'),
        ]
        verbose_name = "سجل إنتاج يومي للتشطيب"
        verbose_name_plural = "سجلات الإنتاج اليومي للتشطيب"

    def __str__(self):
        return f"{self.finishing_record} | {self.work_date} - {self.worker_name}"


class AssemblyStageRecord(models.Model):
    """
    مراحل الأسمبلي والتعبئة:
    المكواة (ironing — لكل قطعة أو مجموعة خط سير) → التعبئة والتغليف (packaging — للموديل المجمّع) → الدَست (dest).
    كل مرحلة لها تاريخ دخول وتاريخ خروج متوقع وتاريخ خروج فعلي + ملاحظات + سجل إنتاج يومي للعمال.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.ForeignKey(
        ModelItem, on_delete=models.CASCADE, related_name='assembly_stage_records', verbose_name="الموديل"
    )
    stage = models.CharField(max_length=20, choices=ASSEMBLY_STAGE_CHOICES, verbose_name="المرحلة")
    # For the ironing stage the record is per garment part / routing group / routing piece.
    # Packaging and dest stay model-level, so part_type is left as ''.
    part_type = models.CharField(max_length=100, blank=True, default='', verbose_name="نوع القطعة")
    piece_label = models.CharField(max_length=100, blank=True, default='', verbose_name="اسم القطعة")
    routing_group = models.ForeignKey(
        ModelRoutingGroup,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='assembly_stage_records',
        verbose_name="مجموعة خط السير",
    )
    routing_piece = models.ForeignKey(
        ModelRoutingPiece,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='assembly_stage_records',
        verbose_name="قطعة خط السير المنفردة",
    )
    pieces_count = models.PositiveIntegerField(
        default=0, verbose_name="عدد القطع المسلمة للمرحلة"
    )
    daily_log_reminder_enabled = models.BooleanField(
        default=True, verbose_name="تفعيل تذكير تسجيل الإنتاج اليومي"
    )
    vendor_name = models.CharField(max_length=150, blank=True, default='', verbose_name="الجهة / الورشة")
    # الربط الاختياري بسجل الورشة المسجل (يُبقى الاسم النصي أعلاه كما هو للتوافقية).
    workshop = models.ForeignKey(Workshop, on_delete=models.SET_NULL, null=True, blank=True, related_name="+", verbose_name="الورشة المسجلة")
    entry_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الدخول")
    expected_exit_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الخروج المتوقع")
    actual_exit_date = models.DateField(blank=True, null=True, verbose_name="تاريخ الخروج الفعلي")
    notes = models.TextField(blank=True, null=True, verbose_name="ملاحظات المرحلة")
    # سعر المرحلة/القطعة (بيانات مالية محمية بصلاحية مستقلة).
    cost_per_piece = models.DecimalField(
        max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر القطعة في المرحلة"
    )
    total_cost = models.DecimalField(
        max_digits=14, decimal_places=2, default=0.0, verbose_name="إجمالي تكلفة المرحلة"
    )
    # تتبع الخصم التلقائي لخامات التعبئة والتغليف (لمنع الخصم المزدوج عند التعديل).
    materials_deducted = models.BooleanField(
        default=False, verbose_name="تم خصم خامات التغليف تلقائياً"
    )
    materials_deducted_details = models.JSONField(
        default=list, blank=True, verbose_name="تفاصيل خامات التغليف المخصومة"
    )
    # مرحلة الدَست: العدد المتوقع للموديل مقابل المنفذ فعلياً وحساب العجز تلقائياً.
    expected_pieces = models.IntegerField(
        default=0, verbose_name="العدد الفعلي المتوقع للموديل"
    )
    completed_pieces = models.IntegerField(
        blank=True, null=True, verbose_name="العدد المنفذ فعلياً"
    )
    shortage_pieces = models.IntegerField(
        default=0, verbose_name="العجز"
    )
    # مرحلة التعبئة والتغليف: مصفوفة فروق وبواقي التعبئة لكل (لون × مقاس) + الإجماليات المحسوبة تلقائياً.
    packaging_variance_matrix = models.JSONField(
        default=dict, blank=True, verbose_name="مصفوفة فروق وبواقي التعبئة والتغليف"
    )
    total_packed_sets = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي الأطقم/القطع المعبأة فعلياً"
    )
    total_actual_leftover = models.PositiveIntegerField(
        default=0, verbose_name="إجمالي البواقي/الفرداني الفعلي"
    )
    total_variance_diff = models.IntegerField(
        default=0, verbose_name="إجمالي الفرق بين الفعلي والمتوقع"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        unique_together = ('model', 'stage', 'part_type')

    def get_part_type_display(self):
        return dict(PART_TYPE_CHOICES).get(self.part_type, self.part_type or '')

    @property
    def stage_label(self) -> str:
        label = ASSEMBLY_STAGE_LABELS.get(self.stage, self.stage)
        if self.stage == 'ironing' and (self.piece_label or self.part_type):
            part_disp = self.piece_label or dict(PART_TYPE_CHOICES).get(self.part_type, self.part_type)
            return f"{label} - {part_disp}"
        return label

    @property
    def is_completed(self) -> bool:
        return bool(self.actual_exit_date)

    @property
    def is_overdue(self) -> bool:
        if not self.actual_exit_date and self.expected_exit_date:
            return self.expected_exit_date < date.today()
        return False

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('asm-stage')
        if self.stage == 'ironing' and not self.piece_label and self.part_type:
            self.piece_label = dict(PART_TYPE_CHOICES).get(self.part_type, self.part_type or '')[:100]
        if self.stage == 'dest' and self.completed_pieces is not None:
            self.shortage_pieces = max(0, int(self.expected_pieces or 0) - int(self.completed_pieces))
        elif self.stage != 'dest':
            self.shortage_pieces = 0
        if self.stage == 'packaging':
            raw_mat = self.packaging_variance_matrix if isinstance(self.packaging_variance_matrix, dict) else {}
            expected_sets_map = getattr(self, '_expected_sets_map_override', None)
            if (
                expected_sets_map is None
                and self.model_id
                and isinstance(raw_mat.get('cells'), dict)
                and raw_mat.get('cells')
            ):
                try:
                    from .services_stages import compute_packaging_expected_sets_map
                    expected_sets_map = compute_packaging_expected_sets_map(self.model)
                except Exception:
                    expected_sets_map = None
            cleaned_mat, t_packed, t_leftover, t_diff = normalize_packaging_variance_matrix(
                raw_mat, expected_sets_map=expected_sets_map
            )
            self.packaging_variance_matrix = cleaned_mat
            self.total_packed_sets = t_packed
            self.total_actual_leftover = t_leftover
            self.total_variance_diff = t_diff
        else:
            if not isinstance(self.packaging_variance_matrix, dict):
                self.packaging_variance_matrix = {}
            self.total_packed_sets = 0
            self.total_actual_leftover = 0
            self.total_variance_diff = 0
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.stage_label} - {self.model.model_code}"


class AssemblyDailyProductionEntry(models.Model):
    """
    صف تسجيل إنتاج يومي لعامل واحد داخل قسم المكواة أو التعبئة والتغليف في يوم محدد.
    يُحسب «العدد» تلقائياً من مصفوفة (اللون × المقاس) مع إمكانية التعديل اليدوي.
    """
    assembly_record = models.ForeignKey(
        AssemblyStageRecord,
        on_delete=models.CASCADE,
        related_name='daily_production_entries',
        verbose_name="سجل المرحلة",
    )
    work_date = models.DateField(db_index=True, verbose_name="تاريخ اليوم")
    employee = models.ForeignKey(
        'HREmployee',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='assembly_daily_entries',
        verbose_name="الموظف",
    )
    worker_name = models.CharField(max_length=150, verbose_name="اسم العامل")
    color_name = models.CharField(max_length=120, blank=True, default='', verbose_name="اللون")
    size_name = models.CharField(max_length=60, blank=True, default='', verbose_name="المقاس")
    quantity = models.PositiveIntegerField(default=0, verbose_name="العدد")
    is_quantity_manual = models.BooleanField(default=False, verbose_name="تم تعديل العدد يدوياً")
    stage_task = models.CharField(max_length=160, blank=True, default='', verbose_name="المرحلة")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="الترتيب")
    updated_by = models.CharField(max_length=150, blank=True, default='', verbose_name="آخر تعديل بواسطة")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['work_date', 'sort_order', 'id']
        indexes = [
            models.Index(fields=['assembly_record', 'work_date'], name='asm_daily_rec_date_idx'),
        ]
        verbose_name = "سجل إنتاج يومي للمكواة والتغليف"
        verbose_name_plural = "سجلات الإنتاج اليومي للمكواة والتغليف"

    def __str__(self):
        return f"{self.assembly_record} | {self.work_date} - {self.worker_name}"


class DozenProductionRun(models.Model):
    """
    تشغيل تصنيع الدست لموديل واحد (1-to-1 مع ModelItem).
    يُسحب العدد الفعلي من العد بعد المكن، وتُسجّل دفعات الدست في DozenProductionLog
    مع تغذية فورية لمخزن الإنتاج التام (FinishedGoodsStock).
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.OneToOneField(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='dozen_run',
        verbose_name="الموديل",
    )
    started_at = models.DateTimeField(auto_now_add=True, verbose_name="تاريخ وساعة الدخول")
    started_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='started_dozen_runs',
        verbose_name="أُدخل بواسطة",
    )
    actual_pieces = models.PositiveIntegerField(
        default=0,
        verbose_name="العدد الفعلي من العد بعد المكن",
    )
    is_temporarily_shelved = models.BooleanField(
        default=False,
        db_index=True,
        verbose_name="تنزيل مؤقت (عجز معلّق)",
    )
    shelved_at = models.DateTimeField(null=True, blank=True, verbose_name="تاريخ التنزيل المؤقت")
    shelved_note = models.TextField(blank=True, default='', verbose_name="ملاحظة التنزيل المؤقت")
    completed_at = models.DateTimeField(null=True, blank=True, verbose_name="تاريخ وساعة الاكتمال")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-started_at', '-id']
        verbose_name = "تشغيل تصنيع دست"
        verbose_name_plural = "تشغيلات تصنيع الدست"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('dzn')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"دست {self.model.model_code} ({self.actual_pieces} قطعة)"


class DozenProductionLog(models.Model):
    """
    دفعة تسجيل دست (12 قطعة لكل دستة + 0..11 قطع إضافية) ضمن تشغيل تصنيع الدست.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    run = models.ForeignKey(
        DozenProductionRun,
        on_delete=models.CASCADE,
        related_name='logs',
        verbose_name="تشغيل الدست",
    )
    dozens_count = models.PositiveIntegerField(default=0, verbose_name="عدد الدست")
    extra_pieces = models.PositiveIntegerField(default=0, verbose_name="قطع إضافية (0-11)")
    total_pieces = models.PositiveIntegerField(default=0, verbose_name="إجمالي القطع")
    recorded_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='dozen_logs',
        verbose_name="سُجّل بواسطة",
    )
    recorded_at = models.DateTimeField(auto_now_add=True, verbose_name="تاريخ وساعة التسجيل")
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")

    class Meta:
        ordering = ['-recorded_at', '-id']
        verbose_name = "دفعة دست مسجلة"
        verbose_name_plural = "دفعات الدست المسجلة"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('dlog')
        self.total_pieces = int(self.dozens_count or 0) * 12 + int(self.extra_pieces or 0)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.run.model.model_code}: {self.dozens_count} دستة + {self.extra_pieces} قطعة ({self.total_pieces})"


class FinishedGoodsStock(models.Model):
    """
    رصيد مخزن الإنتاج التام لموديل واحد (1-to-1 مع ModelItem).
    يتغذى تلقائياً من دفعات الدست (DozenProductionLog) ويحمل السعر ورقم الفرشة.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    model = models.OneToOneField(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='finished_goods_stock',
        verbose_name="الموديل",
    )
    description = models.CharField(
        max_length=255,
        blank=True,
        default='',
        verbose_name="وصف الموديل",
    )
    total_received_pieces = models.PositiveIntegerField(
        default=0,
        verbose_name="إجمالي الوارد (قطعة)",
    )
    total_sold_pieces = models.PositiveIntegerField(
        default=0,
        verbose_name="إجمالي المباع (قطعة)",
    )
    unit_price = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        verbose_name="سعر القطعة",
    )
    farsha_number = models.CharField(
        max_length=50,
        blank=True,
        default='',
        db_index=True,
        verbose_name="رقم الفرشة",
    )
    farsha_assigned_at = models.DateTimeField(
        null=True,
        blank=True,
        verbose_name="تاريخ تسجيل دخول الفرشة",
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']
        verbose_name = "رصيد مخزن الإنتاج التام"
        verbose_name_plural = "أرصدة مخزن الإنتاج التام"

    @property
    def available_pieces(self) -> int:
        return max(0, int(self.total_received_pieces or 0) - int(self.total_sold_pieces or 0))

    @property
    def available_dozens(self) -> int:
        return self.available_pieces // 12

    @property
    def available_remainder_pieces(self) -> int:
        return self.available_pieces % 12

    @property
    def total_value(self) -> Decimal:
        return (Decimal(self.available_pieces) * (self.unit_price or Decimal('0.00'))).quantize(Decimal('0.01'))

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('fgs')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"مخزن تام {self.model.model_code}: {self.available_pieces} قطعة (فرشة: {self.farsha_number or '—'})"


WORKSHOP_EVALUATION_STAGE_CHOICES = [
    ('printing', 'مطابع وتطريز'),
    ('sewing', 'مكن وخياطة'),
    ('finishing', 'تشطيب'),
    ('ironing', 'مكواة'),
    ('packing', 'تعبئة وتغليف'),
]
WORKSHOP_EVALUATION_STAGE_KEYS = [key for key, _label in WORKSHOP_EVALUATION_STAGE_CHOICES]
WORKSHOP_EVALUATION_STAGE_LABELS = dict(WORKSHOP_EVALUATION_STAGE_CHOICES)

# معايير التقييم المخصصة لكل نوع جهة:
# - المطابع والتطريز: 4 معايير (بدون «جودة التشطيب» نهائياً!)
# - ورش المكن والخياطة: تقييم تلقائي من بيانات التشطيب (الهالك + التصاليح) والالتزام بالمواعيد + جودة الخياطة
# - ورش التشطيب: جودة التشطيب النهائي (يدوي 1–5) + الالتزام بموعد التسليم (تلقائي من التواريخ)
# - المكواة / التعبئة والتغليف: 3 معايير
WORKSHOP_EVALUATION_CRITERIA = {
    'printing': [
        ('print_quality', 'جودة الطباعة / التطريز'),
        ('color_accuracy', 'ثبات ودقة الألوان'),
        ('placement_accuracy', 'دقة التموضع والمقاس'),
        ('delivery_timeliness', 'الالتزام بموعد التسليم'),
    ],
    'sewing': [
        ('sewing_quality', 'جودة الخياطة والتشطيب'),
        ('delivery_timeliness', 'الالتزام بموعد التسليم'),
    ],
    'finishing': [
        ('finishing_quality', 'جودة التشطيب النهائي'),
        ('delivery_timeliness', 'الالتزام بموعد التسليم'),
    ],
    'ironing': [
        ('work_quality', 'جودة الكي والفرد'),
        ('finishing_quality', 'نظافة القطعة وسلامة القماش'),
        ('delivery_timeliness', 'الالتزام بموعد التسليم'),
    ],
    'packing': [
        ('work_quality', 'جودة التطبيق والتعبئة'),
        ('finishing_quality', 'دقة الكروت والليبل والتغليف'),
        ('delivery_timeliness', 'الالتزام بموعد التسليم'),
    ],
}


def compute_timeliness_score(expected_date, actual_date):
    """
    حساب نجوم الالتزام بموعد التسليم تلقائياً من الفرق بين المتوقع والفعلي:
    <= 0 يوم = 5★، 1–2 يوم = 4★، 3–4 أيام = 3★، 5–6 أيام = 2★، >= 7 أيام = 1★.
    """
    if not expected_date or not actual_date:
        return None
    if hasattr(expected_date, 'date') and not isinstance(expected_date, date):
        expected_date = expected_date.date()
    if hasattr(actual_date, 'date') and not isinstance(actual_date, date):
        actual_date = actual_date.date()
    late_days = (actual_date - expected_date).days
    if late_days <= 0:
        return 5.0
    if late_days <= 2:
        return 4.0
    if late_days <= 4:
        return 3.0
    if late_days <= 6:
        return 2.0
    return 1.0


def compute_repairs_score(repairs_rate_pct):
    """
    تحويل نسبة التصاليح % إلى تقييم من 1 إلى 5 نجوم:
    < 2% = 5.0★، > 10% = 1.0★، وتدرج خطي دقيق بين 2% و10%.
    """
    if repairs_rate_pct is None:
        return None
    rate = max(0.0, float(repairs_rate_pct))
    if rate <= 2.0:
        return 5.0
    if rate >= 10.0:
        return 1.0
    score = 5.0 - ((rate - 2.0) / 8.0) * 4.0
    return round(max(1.0, min(5.0, score)), 2)


def compute_scrap_score(scrap_rate_pct):
    """
    تحويل نسبة الهالك % إلى تقييم من 1 إلى 5 نجوم:
    < 0.5% = 5.0★، > 3% = 1.0★، وتدرج خطي دقيق بين 0.5% و3%.
    """
    if scrap_rate_pct is None:
        return None
    rate = max(0.0, float(scrap_rate_pct))
    if rate <= 0.5:
        return 5.0
    if rate >= 3.0:
        return 1.0
    score = 5.0 - ((rate - 0.5) / 2.5) * 4.0
    return round(max(1.0, min(5.0, score)), 2)


def compute_sewing_weighted_score(scrap_score=None, repairs_score=None, timeliness_score=None):
    """
    التقييم العام الموزون لورشة المكن:
    وزن الهالك 45% + وزن التصاليح 30% + وزن الالتزام بالمواعيد 25%،
    مع إعادة توزيع الأوزان على المعايير المتاحة فقط عند غياب أحدها.
    """
    components = []
    if scrap_score is not None:
        components.append((float(scrap_score), 0.45))
    if repairs_score is not None:
        components.append((float(repairs_score), 0.30))
    if timeliness_score is not None:
        components.append((float(timeliness_score), 0.25))
    if not components:
        return None
    total_weight = sum(w for _, w in components)
    if total_weight <= 0:
        return None
    weighted = sum(s * w for s, w in components) / total_weight
    return round(max(1.0, min(5.0, weighted)), 2)


def get_workshop_criteria_defs(stage: str):
    norm = 'packing' if stage == 'packaging' else (stage or 'sewing')
    return WORKSHOP_EVALUATION_CRITERIA.get(norm, WORKSHOP_EVALUATION_CRITERIA['sewing'])


class WorkshopEvaluation(models.Model):
    """
    تقييم أداء الورش والمطابع (1–5 نجوم) بمعايير مخصصة لكل نوع جهة (criteria_scores)
    مع الحفاظ التام على التوافقية مع الحقول التاريخية (delivery_timeliness / work_quality / finishing_quality).
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    workshop = models.ForeignKey(
        Workshop, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='evaluations', verbose_name="الورشة المسجلة"
    )
    workshop_name = models.CharField(max_length=200, db_index=True, verbose_name="اسم الورشة / المطبعة")
    stage = models.CharField(
        max_length=20, choices=WORKSHOP_EVALUATION_STAGE_CHOICES, default='sewing',
        db_index=True, verbose_name="فئة الورشة"
    )
    model = models.ForeignKey(
        ModelItem, on_delete=models.CASCADE, related_name='workshop_evaluations', verbose_name="الموديل"
    )
    print_dispatch = models.ForeignKey(
        PrintDispatch, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='evaluations', verbose_name="إرسالية المطبعة"
    )
    sewing_dispatch = models.ForeignKey(
        SewingDispatch, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='evaluations', verbose_name="إرسالية المكن"
    )
    finishing_record = models.ForeignKey(
        FinishingRecord, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='evaluations', verbose_name="سجل التشطيب"
    )
    assembly_stage_record = models.ForeignKey(
        AssemblyStageRecord, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='evaluations', verbose_name="سجل مرحلة الأسمبلي"
    )
    delivery_timeliness = models.PositiveSmallIntegerField(default=5, verbose_name="ميعاد التسليم")
    work_quality = models.PositiveSmallIntegerField(default=5, verbose_name="جودة الشغل")
    finishing_quality = models.PositiveSmallIntegerField(default=5, verbose_name="جودة التشطيب")
    criteria_scores = models.JSONField(
        default=dict,
        blank=True,
        verbose_name="درجات المعايير المخصصة حسب نوع الجهة",
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات التقييم")
    evaluated_by = models.CharField(max_length=150, blank=True, default='', verbose_name="المُقيِّم")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "تقييم ورشة"
        verbose_name_plural = "تقييمات الورش"

    def get_resolved_criteria_scores(self) -> dict:
        """
        يُرجع درجات المعايير المعتمدة لنوع الجهة فقط (مع توافق كامل مع التقييمات القديمة):
        - للمطابع: لا يتضمن finishing_quality أبداً.
        """
        raw = self.criteria_scores if isinstance(self.criteria_scores, dict) else {}
        stage = self.stage or 'sewing'
        defs = get_workshop_criteria_defs(stage)
        resolved = {}
        for key, _label in defs:
            val = raw.get(key)
            if val is None:
                # توافق تام مع التقييمات القديمة التي لم تحفظ criteria_scores.
                if key == 'delivery_timeliness':
                    val = self.delivery_timeliness
                elif key in ('print_quality', 'sewing_quality', 'work_quality'):
                    val = self.work_quality
                elif key in ('color_accuracy', 'placement_accuracy'):
                    val = self.work_quality
                elif key == 'finishing_quality':
                    val = self.finishing_quality
                else:
                    val = 5
            try:
                resolved[key] = max(1, min(5, int(round(float(val or 5)))))
            except (TypeError, ValueError):
                resolved[key] = 5
        return resolved

    @property
    def overall_score(self) -> float:
        raw = self.criteria_scores if isinstance(self.criteria_scores, dict) else {}
        defs = get_workshop_criteria_defs(self.stage)
        expected_keys = [k for k, _ in defs]
        if raw and any(k in raw for k in expected_keys):
            resolved = self.get_resolved_criteria_scores()
            vals = [resolved[k] for k in expected_keys if k in resolved]
            if vals:
                return round(sum(vals) / float(len(vals)), 2)
        return round(
            (int(self.delivery_timeliness or 0) + int(self.work_quality or 0) + int(self.finishing_quality or 0)) / 3.0,
            2,
        )

    def save(self, *args, **kwargs):
        if self.stage == 'packaging':
            self.stage = 'packing'
        if not self.client_id:
            self.client_id = generate_client_id('weval')
        self.delivery_timeliness = max(1, min(5, int(self.delivery_timeliness or 5)))
        self.work_quality = max(1, min(5, int(self.work_quality or 5)))
        self.finishing_quality = max(1, min(5, int(self.finishing_quality or 5)))
        if isinstance(self.criteria_scores, dict) and self.criteria_scores:
            defs = get_workshop_criteria_defs(self.stage)
            allowed_keys = {k for k, _ in defs}
            cleaned = {}
            for k, v in self.criteria_scores.items():
                if k in allowed_keys and v not in (None, ''):
                    try:
                        cleaned[k] = max(1, min(5, int(round(float(v)))))
                    except (TypeError, ValueError):
                        pass
            self.criteria_scores = cleaned
        elif not isinstance(self.criteria_scores, dict):
            self.criteria_scores = {}
        super().save(*args, **kwargs)

    def __str__(self):
        return f"تقييم {self.workshop_name} ({self.model.model_code}) - {self.overall_score}/5"


# ---------------------------------------------------------------------------
# Packaging & Operating Materials MRP (خامات التشغيل والأمبالاج)
# فئات ديناميكية: يمكن إضافة أي فئة جديدة أو حذفها من الواجهة.
# الخمس فئات التالية تُزرع كبيانات أولية افتراضية فقط، ولكل فئة قاعدة استهلاك
# لكل قطعة ومقاسات ومورد وحد تنبيه ورصيد.
# ---------------------------------------------------------------------------
PACKAGING_MATERIAL_CHOICES = [
    ('bags', 'أكياس البلاستيك'),
    ('cartons', 'الكرتون'),
    ('hangers', 'الشماعات'),
    ('newborn_bags', 'أكياس حديثي الولادة'),
    ('dozen_bags', 'أكياس الدست'),
]

PACKAGING_MATERIAL_KEYS = [key for key, _label in PACKAGING_MATERIAL_CHOICES]

PACKAGING_MATERIAL_LABELS = dict(PACKAGING_MATERIAL_CHOICES)

PACKAGING_MATERIAL_EMOJI = {
    'bags': '🛍️',
    'cartons': '📦',
    'hangers': '🧷',
    'newborn_bags': '👶',
    'dozen_bags': '🎁',
}

# وحدات القياس المتاحة لخامات التشغيل.
PACKAGING_MATERIAL_UNIT_CHOICES = [
    ('قطعة', 'قطعة'),
    ('كيلو', 'كيلو'),
    ('دستة', 'دستة'),
    ('متر', 'متر'),
]

PACKAGING_MATERIAL_UNIT_KEYS = [key for key, _label in PACKAGING_MATERIAL_UNIT_CHOICES]

# نمط القاعدة: ثابتة (صف واحد يطبق على كل المقاسات) أو متغيرة حسب كل مقاس.
PACKAGING_MATERIAL_RULE_MODE_CHOICES = [
    ('fixed', 'ثابتة لكل المقاسات المختارة'),
    ('variable', 'متغيرة حسب المقاس'),
]

PACKAGING_MATERIAL_RULE_MODE_KEYS = [key for key, _label in PACKAGING_MATERIAL_RULE_MODE_CHOICES]

# أنواع حركة مخزون خامات التشغيل.
PACKAGING_MATERIAL_TRANSACTION_CHOICES = [
    ('add', 'وارد جديد'),
    ('deduct', 'منصرف'),
    ('adjust', 'تعديل الرصيد'),
]


class PackagingMaterialRule(models.Model):
    """
    قاعدة خامة تشغيل واحدة (أكياس / كرتون / شماعات / ...).
    توجد خمس قواعد ثابتة تُزرع تلقائياً، ويُحفظ فيها الوحدة وفئات المقاسات ونمط القاعدة.
    تفاصيل كل مقاس تُحفظ في PackagingMaterialSizeRule.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    material_key = models.CharField(
        max_length=60, unique=True, verbose_name="نوع الخامة"
    )
    name = models.CharField(max_length=200, blank=True, default='', verbose_name="اسم الخامة")
    icon = models.CharField(max_length=20, blank=True, default='', verbose_name="أيقونة الخامة")
    unit = models.CharField(
        max_length=30, choices=PACKAGING_MATERIAL_UNIT_CHOICES, default='قطعة', verbose_name="وحدة القياس"
    )
    rule_mode = models.CharField(
        max_length=20, choices=PACKAGING_MATERIAL_RULE_MODE_CHOICES, default='fixed', verbose_name="نمط القاعدة"
    )
    applicable_size_groups = models.JSONField(default=list, blank=True, verbose_name="فئات المقاسات المستهدفة")
    is_active = models.BooleanField(default=True, verbose_name="مفعّلة")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['id']
        verbose_name = "قاعدة خامة تشغيل"
        verbose_name_plural = "قواعد خامات التشغيل"

    @property
    def label(self) -> str:
        return self.name or PACKAGING_MATERIAL_LABELS.get(self.material_key, self.material_key)

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pack-mat')
        if not self.name:
            self.name = PACKAGING_MATERIAL_LABELS.get(self.material_key, self.material_key)
        if not self.icon:
            self.icon = PACKAGING_MATERIAL_EMOJI.get(self.material_key, '📦')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.label


class PackagingMaterialSizeRule(models.Model):
    """
    تفاصيل خامة التشغيل لمقاس/فئة مقاس محددة:
    معدل الاستهلاك لكل قطعة + المقاسات والمواصفات + المورد + حد التنبيه + الرصيد الحالي.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    rule = models.ForeignKey(
        PackagingMaterialRule, on_delete=models.CASCADE, related_name='size_rules', verbose_name="الخامة"
    )
    size_group_id = models.CharField(
        max_length=100, blank=True, default='', db_index=True, verbose_name="معرف فئة المقاس"
    )
    size_group_name = models.CharField(max_length=150, blank=True, default='', verbose_name="فئة المقاس")
    consumption_per_piece = models.FloatField(default=0.0, verbose_name="معدل الاستهلاك لكل قطعة")
    # سعر الوحدة لخامة التشغيل (بيانات مالية محمية بصلاحية مستقلة).
    price_per_unit = models.DecimalField(
        max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر الوحدة"
    )
    dimensions_spec = models.CharField(
        max_length=255, blank=True, default='', verbose_name="المقاسات والمواصفات"
    )
    supplier = models.ForeignKey(
        Supplier, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='packaging_material_sizes', verbose_name="المورد"
    )
    min_alert_threshold = models.FloatField(default=0.0, verbose_name="حد التنبيه الأدنى")
    current_stock = models.FloatField(default=0.0, verbose_name="الرصيد الحالي")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['id']
        unique_together = ('rule', 'size_group_id')
        verbose_name = "تفاصيل خامة تشغيل حسب المقاس"
        verbose_name_plural = "تفاصيل خامات التشغيل حسب المقاس"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pack-mat-size')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.rule.label} - {self.size_group_name or 'كل المقاسات'}"


class PackagingMaterialTransaction(models.Model):
    """سجل حركة مخزون خامة تشغيل (وارد / منصرف / تعديل رصيد)."""
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    size_rule = models.ForeignKey(
        PackagingMaterialSizeRule, on_delete=models.CASCADE, related_name='transactions', verbose_name="صف الخامة"
    )
    operation = models.CharField(
        max_length=20, choices=PACKAGING_MATERIAL_TRANSACTION_CHOICES, default='add', verbose_name="نوع الحركة"
    )
    amount = models.FloatField(default=0.0, verbose_name="الكمية")
    # سعر الوحدة وقت الحركة (بيانات مالية محمية بصلاحية مستقلة).
    price_per_unit = models.DecimalField(
        max_digits=12, decimal_places=2, default=0.0, verbose_name="سعر الوحدة"
    )
    model = models.ForeignKey(
        ModelItem,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='packaging_material_transactions',
        verbose_name="الموديل",
    )
    model_code_ref = models.CharField(
        max_length=150, blank=True, default='', db_index=True, verbose_name="كود الموديل"
    )
    notes = models.TextField(blank=True, default='', verbose_name="ملاحظات")
    timestamp = models.CharField(max_length=100, blank=True, default='', verbose_name="وقت الحركة")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = "حركة خامة تشغيل"
        verbose_name_plural = "حركات خامات التشغيل"

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('pack-mat-txn')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.size_rule} - {self.get_operation_display()} {self.amount}"


# ---------------------------------------------------------------------------
# لوحة المتابعة الصباحية للإدارة — حفظ قرارات التجاهل والتذكير والاستكمال
# ---------------------------------------------------------------------------
DASHBOARD_ALERT_CATEGORY_CHOICES = [
    ('shortage', 'عجوزات'),
    ('delayed_production', 'متأخرات الإنتاج'),
    ('low_stock', 'خامات تحت حد الأمان'),
    ('hr_pending', 'معلّقات الموارد البشرية'),
]
DASHBOARD_ALERT_CATEGORY_KEYS = [key for key, _label in DASHBOARD_ALERT_CATEGORY_CHOICES]
DASHBOARD_ALERT_CATEGORY_LABELS = dict(DASHBOARD_ALERT_CATEGORY_CHOICES)

DASHBOARD_ALERT_STATUS_CHOICES = [
    ('active', 'نشط'),
    ('snoozed', 'مؤجل للتذكير'),
    ('dismissed', 'متجاهل نهائياً'),
    ('resolved', 'تم اتخاذ إجراء'),
]
DASHBOARD_ALERT_STATUS_KEYS = [key for key, _label in DASHBOARD_ALERT_STATUS_CHOICES]
DASHBOARD_ALERT_STATUS_LABELS = dict(DASHBOARD_ALERT_STATUS_CHOICES)


class DashboardAlertState(models.Model):
    """
    حالة وقرار الإدارة على كل بند في لوحة المتابعة الصباحية (تجاهل / تذكير / اتخاذ إجراء).
    """
    alert_key = models.CharField(
        max_length=180,
        unique=True,
        db_index=True,
        verbose_name="مفتاح التنبيه الحتمي",
    )
    category = models.CharField(
        max_length=40,
        choices=DASHBOARD_ALERT_CATEGORY_CHOICES,
        db_index=True,
        verbose_name="القسم",
    )
    status = models.CharField(
        max_length=20,
        choices=DASHBOARD_ALERT_STATUS_CHOICES,
        default='active',
        db_index=True,
        verbose_name="الحالة",
    )
    snooze_until = models.DateTimeField(
        null=True,
        blank=True,
        db_index=True,
        verbose_name="موعد التذكير القادم",
    )
    action_note = models.TextField(
        blank=True,
        default='',
        verbose_name="ملاحظة القرار",
    )
    updated_by = models.ForeignKey(
        UserProfile,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='dashboard_alert_states',
        verbose_name="تم التحديث بواسطة",
    )
    updated_by_name = models.CharField(
        max_length=150,
        blank=True,
        default='',
        verbose_name="اسم القائم بالتحديث",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']
        verbose_name = "حالة تنبيه لوحة المتابعة"
        verbose_name_plural = "حالات تنبيهات لوحة المتابعة"

    def __str__(self):
        return f"{self.alert_key} [{self.status}]"


VELOCITY_MONITOR_DEPARTMENT_CHOICES = [
    ('cutting', 'القص'),
    ('printing', 'المطابع والتطريز'),
    ('sewing', 'المكن والخياطة'),
    ('finishing', 'التشطيب'),
    ('dozens', 'الدَست'),
]
VELOCITY_MONITOR_DEPARTMENT_LABELS = dict(VELOCITY_MONITOR_DEPARTMENT_CHOICES)

VELOCITY_MONITOR_UNIT_CHOICES = [
    ('pieces', 'قطعة'),
    ('sets', 'طقم'),
    ('models', 'موديل'),
    ('dozens', 'دستة'),
]
VELOCITY_MONITOR_UNIT_LABELS = dict(VELOCITY_MONITOR_UNIT_CHOICES)

VELOCITY_MONITOR_PERIOD_CHOICES = [
    ('today', 'اليوم'),
    ('7d', 'آخر 7 أيام'),
    ('30d', 'آخر 30 يوم'),
    ('this_month', 'الشهر الحالي'),
    ('custom', 'فترة مخصصة'),
]
VELOCITY_MONITOR_PERIOD_LABELS = dict(VELOCITY_MONITOR_PERIOD_CHOICES)

VELOCITY_MONITOR_GRANULARITY_CHOICES = [
    ('daily', 'يومي'),
    ('weekly', 'أسبوعي'),
    ('monthly', 'شهري'),
]
VELOCITY_MONITOR_GRANULARITY_LABELS = dict(VELOCITY_MONITOR_GRANULARITY_CHOICES)


class ReportVelocityMonitor(models.Model):
    """
    بطاقة مراقبة إنتاج وسرعة مثبّتة في تبويب «الإنتاج والسرعة» لكل مستخدم (بما في ذلك sudo)
    لمزامنة الإعدادات بين الموبايل والكمبيوتر تلقائياً.
    """
    owner_key = models.CharField(
        max_length=64,
        db_index=True,
        verbose_name="مفتاح المالك",
    )
    title = models.CharField(
        max_length=120,
        blank=True,
        default='',
        verbose_name="عنوان المراقبة",
    )
    department = models.CharField(
        max_length=24,
        choices=VELOCITY_MONITOR_DEPARTMENT_CHOICES,
        default='cutting',
        verbose_name="القسم",
    )
    unit = models.CharField(
        max_length=20,
        choices=VELOCITY_MONITOR_UNIT_CHOICES,
        default='pieces',
        verbose_name="وحدة القياس",
    )
    period = models.CharField(
        max_length=20,
        choices=VELOCITY_MONITOR_PERIOD_CHOICES,
        default='30d',
        verbose_name="الفترة الزمنية",
    )
    granularity = models.CharField(
        max_length=16,
        choices=VELOCITY_MONITOR_GRANULARITY_CHOICES,
        default='daily',
        verbose_name="التجميع الزمني",
    )
    brand = models.ForeignKey(
        FactoryBrand,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='velocity_monitors',
        verbose_name="البراند / المصنع",
    )
    custom_date_from = models.DateField(null=True, blank=True, verbose_name="من تاريخ (مخصص)")
    custom_date_to = models.DateField(null=True, blank=True, verbose_name="إلى تاريخ (مخصص)")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="ترتيب العرض")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['sort_order', 'id']
        verbose_name = "مراقبة إنتاج مثبّتة"
        verbose_name_plural = "مراقبات الإنتاج المثبّتة"

    def save(self, *args, **kwargs):
        if self.department != 'dozens' and self.unit == 'dozens':
            self.unit = 'pieces'
        super().save(*args, **kwargs)

    def __str__(self):
        return self.title or f"{self.owner_key}: {self.department} ({self.unit})"


# ---------------------------------------------------------------------------
# Human Resources (HR) - الموارد البشرية
# ---------------------------------------------------------------------------

# أقسام المصنع الثابتة (11 قسماً) المستخدمة في الوظائف والموظفين.
HR_DEPARTMENT_CHOICES = [
    ('design', 'التصميم'),
    ('cutting', 'القص'),
    ('fabric_warehouse', 'مخزن القماش'),
    ('accessories_warehouse', 'مخزن الإكسسوارات'),
    ('sorting_control', 'الفرز والكنترول'),
    ('sewing', 'المكن والخياطة'),
    ('finishing', 'التشطيب'),
    ('ironing', 'المكواة'),
    ('packaging', 'التعبئة والتغليف'),
    ('administration', 'الإداريين'),
    ('crow', 'العمال (Crew)'),
    ('accounting', 'المحاسبين (Accounting)'),
]

HR_DEPARTMENT_KEYS = [key for key, _label in HR_DEPARTMENT_CHOICES]
HR_DEPARTMENT_LABELS = dict(HR_DEPARTMENT_CHOICES)

# أيام الأسبوع (يوم الإجازة الأسبوعية المدفوعة الأجر).
WEEK_DAY_CHOICES = [
    ('Saturday', 'السبت'),
    ('Sunday', 'الأحد'),
    ('Monday', 'الإثنين'),
    ('Tuesday', 'الثلاثاء'),
    ('Wednesday', 'الأربعاء'),
    ('Thursday', 'الخميس'),
    ('Friday', 'الجمعة'),
]

WEEK_DAY_LABELS = dict(WEEK_DAY_CHOICES)
DEFAULT_WEEKLY_OFF_DAY = 'Sunday'

# طريقة تطبيق قواعد التأخير/الخصم على الموظف.
HR_RULE_APPLICATION_CHOICES = [
    ('auto', 'تطبيق القواعد تلقائياً'),
    ('manual_review', 'مراجعة يدوية أولاً في الحضور والانصراف'),
]

# حالات سجل الحضور اليومي.
HR_ATTENDANCE_STATUS_CHOICES = [
    ('present', 'حاضر'),
    ('absent', 'غائب'),
    ('leave', 'إجازة'),
    ('missing_punch', 'بصمة ناقصة'),
]

HR_ATTENDANCE_STATUS_LABELS = dict(HR_ATTENDANCE_STATUS_CHOICES)

# حالة مراجعة الخصومات المحتسبة من الحضور.
HR_REVIEW_STATUS_CHOICES = [
    ('auto_applied', 'مطبق تلقائياً'),
    ('pending_review', 'بانتظار المراجعة'),
    ('approved', 'تم الاعتماد'),
    ('rejected', 'مرفوض'),
]

HR_REVIEW_STATUS_LABELS = dict(HR_REVIEW_STATUS_CHOICES)

# قرار الغياب على سجل الحضور اليومي (ثلاثة خيارات واضحة).
HR_ABSENCE_DECISION_CHOICES = [
    ('', 'بانتظار القرار'),
    ('unexcused', 'بدون عذر (خصم يومين)'),
    ('excused_unpaid', 'بعذر (خصم اليوم فقط)'),
    ('paid_company', 'على حساب الشركة (مدفوع)'),
]

HR_ABSENCE_DECISION_LABELS = dict(HR_ABSENCE_DECISION_CHOICES)

# نوع الجزاء اليدوي (أيام أو ساعات).
HR_PENALTY_TYPE_CHOICES = [
    ('days', 'أيام'),
    ('hours', 'ساعات'),
]


