from decimal import Decimal, ROUND_HALF_UP
from rest_framework import serializers
from django.utils import timezone
from .models import (
    SystemSetting, GlobalSettings, Role, UserProfile, SizeDef, Supplier, Workshop,
    WORKSHOP_TYPE_KEYS, WORKSHOP_TYPE_LABELS,
    Fabric, FabricColor, FabricTransaction,
    FabricCycleCountSession, FabricCycleCountItem,
    AccessoryType, Accessory, AccessoryTransaction,
    AccessoryCycleCountSession, AccessoryCycleCountItem,
    PurchaseRequest,
    FactoryBrand,
    ModelItem, ModelRequirement, ModelAccessory, ModelTimeline,
    ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep,
    CuttingRecord, CuttingSpreadLayer, CuttingFabricDisposition, CUTTING_DISPOSITION_TYPE_LABELS, QCRecord, PrintDispatch,
    SewingDispatch, AppNotification, InternalMessage, AuditLog, ModelStageRollbackLog,
    PackagingRequirement, ModelSecondaryRequirement, FinishingRecord, FinishingDailyProductionEntry,
    AssemblyStageRecord, AssemblyDailyProductionEntry,
    DozenProductionRun, DozenProductionLog, FinishedGoodsStock,
    Customer, Invoice, InvoiceItem,
    CustomerPayment, PaymentCollectionBatch, SalesReturnInvoice, SalesReturnItem,
    AccountingSeason, CustomerSeasonOpeningBalance,
    CustomerCheque, BadChequeDrawer, CustomerAdjustment,
    WorkshopEvaluation, WORKSHOP_EVALUATION_STAGE_LABELS,
    WORKSHOP_EVALUATION_CRITERIA, get_workshop_criteria_defs,
    PackagingMaterialRule, PackagingMaterialSizeRule, PackagingMaterialTransaction,
    PART_STAGE_LABELS, PART_STAGE_ORDER, PART_TYPE_CHOICES,
    HRJobTitle, HREmployee, HRAttendanceSettings,
    HRAttendanceRecord, HRPenalty, HRLoan, HRPayrollSnapshot,
    HRBonusPlan, HRDirectBonus,
    RANK_SUDO, RANK_LEVEL_THREE, DEFAULT_RANK_LEVEL,
    coerce_rank_level, rank_visibility_label, SALARY_PERMISSION_KEYS,
    normalize_ui_preferences,
)
from .storage_r2 import (
    clean_public_image_url,
    normalize_image_field,
    resolve_branding_logo_url,
    thumb_url_for_image_url,
)
from .hr_employee_io import compute_employee_missing_fields


def resolve_by_id(model_cls, val):
    if val is None or val == '':
        return None
    s_val = str(val).strip()
    obj = model_cls.objects.filter(client_id=s_val).first()
    if obj:
        return obj
    if s_val.isdigit():
        return model_cls.objects.filter(pk=int(s_val)).first()
    return None


def get_ext_id(obj) -> str:
    if not obj:
        return ''
    return obj.client_id or str(obj.id)


def supplier_ext_id(instance) -> str:
    """المعرف الخارجي للمورد المرتبط بحركة مخزن (نص فارغ إن لم يوجد)."""
    if not getattr(instance, 'supplier_id', None):
        return ''
    return get_ext_id(instance.supplier)


def workshop_ext_id(instance) -> str:
    """المعرف الخارجي للورشة المسجلة المرتبطة بسجل تشغيل (نص فارغ إن لم توجد)."""
    if not getattr(instance, 'workshop_id', None):
        return ''
    return get_ext_id(instance.workshop)


def to_date_str(value) -> str:
    """Return an ISO date string for date objects or raw string inputs (never raises)."""
    if not value:
        return ''
    if hasattr(value, 'isoformat'):
        return value.isoformat()
    return str(value)


def viewer_rank_from_context(context) -> int:
    """رتبة المستخدم الحالي من سياق الطلب.

    Fail-closed: عند غياب الطلب/الهوية نفترض أدنى رتبة (RANK_LEVEL_THREE)
    حتى لا تُكشف مسميات الرتب (rank_label) بالخطأ إذا استُدعي أي Serializer
    دون تمرير ``request`` في الـ context.
    """
    request = (context or {}).get('request')
    profile = getattr(request, 'user_profile', None) if request else None
    if profile is None:
        return RANK_LEVEL_THREE
    if profile.is_sudo or profile.username.lower() == 'sudo':
        return RANK_SUDO
    return coerce_rank_level(profile.rank_level)


def rank_payload(instance, context) -> dict:
    """حقول الرتبة مع مسمى نسبي حسب رتبة الناظر (يُخفى المسمى للرتبة 3)."""
    viewer_rank = viewer_rank_from_context(context)
    rank = coerce_rank_level(getattr(instance, 'rank_level', DEFAULT_RANK_LEVEL))
    payload = {'rank_level': rank}
    if viewer_rank != RANK_LEVEL_THREE:
        payload['rank_label'] = rank_visibility_label(viewer_rank, rank)
    return payload


def to_time_str(value, fallback: str = '') -> str:
    """Return 'HH:MM' for time objects or raw string inputs (never raises)."""
    if not value:
        return fallback
    if hasattr(value, 'strftime'):
        return value.strftime('%H:%M')
    text = str(value).strip()
    return text[:5] if len(text) >= 5 else text


def _viewer_profile(context):
    """Resolve the profile bound to the current request (None when unavailable)."""
    request = (context or {}).get('request') if context else None
    if request is None:
        return None
    profile = getattr(request, 'user_profile', None)
    if profile is None:
        # Imported lazily to avoid importing permissions at module load time.
        from .permissions import resolve_profile_from_request

        profile = resolve_profile_from_request(request)
    return profile


def viewer_can_view(context, *permission_keys) -> bool:
    """
    True when the request-bound viewer may see a sensitive field.

    Serializers instantiated without an HTTP request (management commands,
    seeds, nested internal serialization) keep the full representation because
    no untrusted viewer is involved. Sudo always sees everything.
    """
    profile = _viewer_profile(context)
    if profile is None:
        if isinstance(context, dict) and ('request' in context or 'user_profile' in context):
            return False
        return True
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return any(profile.has_perm(key) for key in permission_keys)


def resolve_effective_company_name(instance) -> str:
    raw_company = (getattr(instance, 'company_name', '') or '').strip()
    raw_site = (getattr(instance, 'site_name', '') or '').strip()
    if raw_company and (
        raw_company != 'Joneer'
        or raw_site in ('', 'نظام إدارة المصنع', 'Joneer')
    ):
        return raw_company
    if raw_site:
        return raw_site
    return 'Joneer'


def serialize_public_branding(instance) -> dict:
    """Returns ONLY non-sensitive public white-label branding fields (zero internal IDs or factory data).

    Dual Light/Dark Logo Automatic Fallback Rule:
      - company_logo_light_url = resolved company_logo (falls back to company_logo_dark if only dark uploaded)
      - company_logo_dark_url  = resolved company_logo_dark (falls back to company_logo if only light uploaded)
      - company_logo_url       = company_logo_light_url (backwards compatibility & A4 print)
    """
    company_name = resolve_effective_company_name(instance)
    raw_light_url = resolve_branding_logo_url(
        getattr(instance, 'company_logo', ''),
        legacy_logo=getattr(instance, 'logo', ''),
    )
    raw_dark_url = resolve_branding_logo_url(
        getattr(instance, 'company_logo_dark', ''),
    )
    company_logo_light_url = raw_light_url or raw_dark_url
    company_logo_dark_url = raw_dark_url or raw_light_url
    return {
        'company_name': company_name,
        'company_subtitle': (getattr(instance, 'company_subtitle', '') or '').strip(),
        'company_logo_url': company_logo_light_url,
        'company_logo_light_url': company_logo_light_url,
        'company_logo_dark_url': company_logo_dark_url,
        'company_phone': (getattr(instance, 'company_phone', '') or '').strip(),
        'company_address': (getattr(instance, 'company_address', '') or '').strip(),
    }


class GlobalSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = GlobalSettings
        fields = '__all__'

    def validate_logo(self, value):
        # Base64 from older clients is uploaded to R2 and replaced by its URL.
        return normalize_image_field(value, 'settings', 'شعار الموقع')

    def _system_setting_list(self, key, inner_key):
        """
        يقرأ قائمة محفوظة داخل SystemSetting.value بأمان.
        يُرجع [] لو الإعداد غير موجود أو قيمته ليست dict أو الحقل الداخلي ليس list،
        بدلاً من رفع استثناء على بيانات قديمة/تالفة.
        """
        setting = SystemSetting.objects.filter(key=key).first()
        if setting and isinstance(setting.value, dict):
            value = setting.value.get(inner_key)
            if isinstance(value, list):
                return value
        return []

    def to_representation(self, instance):
        branding = serialize_public_branding(instance)
        raw_light_url = resolve_branding_logo_url(
            getattr(instance, 'company_logo', ''),
            legacy_logo=getattr(instance, 'logo', ''),
        )
        raw_dark_url = resolve_branding_logo_url(
            getattr(instance, 'company_logo_dark', ''),
        )
        return {
            'id': str(instance.id),
            'site_name': branding['company_name'] or instance.site_name or 'Joneer',
            'logo': instance.logo or branding['company_logo_light_url'] or '🏭',
            'company_name': branding['company_name'],
            'company_subtitle': branding['company_subtitle'],
            'company_logo': (instance.company_logo or '').strip(),
            'company_logo_dark': (getattr(instance, 'company_logo_dark', '') or '').strip(),
            'company_logo_url': branding['company_logo_url'],
            'company_logo_light_url': branding['company_logo_light_url'],
            'company_logo_dark_url': branding['company_logo_dark_url'],
            'has_light_logo': bool(raw_light_url),
            'has_dark_logo': bool(raw_dark_url),
            'company_phone': branding['company_phone'],
            'company_address': branding['company_address'],
            'footer_title': instance.footer_title or '🏭 نظام إدارة المصنع المتكامل - مصانع الملابس الجاهزة (ERP v2.0)',
            'copyright_text': instance.copyright_text or f'تم التطوير لدعم دورة الإنتاج الشاملة والصلاحيات المتقدمة © {instance.updated_at.year if instance.updated_at else 2026}',
            'whatsapp_supplier_template': instance.whatsapp_supplier_template or '',
            'default_sewing_instructions': instance.default_sewing_instructions or '',
            'internal_message_templates': instance.internal_message_templates if isinstance(instance.internal_message_templates, list) else [],
            'favorite_accessory_ids': self._system_setting_list('favorite_accessory_ids', 'ids'),
            'accessory_groups': self._system_setting_list('accessory_groups', 'groups'),
            'department_targets': instance.department_targets if isinstance(instance.department_targets, dict) else {},
            'fabric_alert_threshold': float(instance.fabric_alert_threshold if instance.fabric_alert_threshold is not None else 25),
            'cheque_alert_days_before': int(instance.cheque_alert_days_before if instance.cheque_alert_days_before is not None else 5),
            'updated_by': instance.updated_by or '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class RoleSerializer(serializers.ModelSerializer):
    permissions = serializers.JSONField(required=False)
    users_count = serializers.SerializerMethodField()

    class Meta:
        model = Role
        fields = '__all__'

    def get_users_count(self, obj):
        annotated = getattr(obj, '_users_count', None)
        if annotated is not None:
            return int(annotated)
        return obj.users.exclude(username__iexact='sudo').exclude(is_sudo=True).count()

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'description': instance.description or '',
            'permissions': instance.get_permissions_dict(),
            'notification_permissions': instance.get_notification_permissions_dict(),
            'delegatable_permissions': list(instance.delegatable_permissions or []),
            'users_count': self.get_users_count(instance),
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            **rank_payload(instance, self.context),
        }


class UserProfileSerializer(serializers.ModelSerializer):
    role_details = RoleSerializer(source='role', read_only=True)

    class Meta:
        model = UserProfile
        fields = '__all__'
        extra_kwargs = {
            'password_hash': {'write_only': True},
            'auth_token': {'write_only': True},
        }

    def to_representation(self, instance):
        role_name = instance.role.name if instance.role else (instance.role_title or 'موظف تشغيل')
        role_ext_id = get_ext_id(instance.role) if instance.role else None
        creator = instance.created_by
        # حساب sudo يبقى مخفياً تماماً: لا نكشف هويته عبر حقول الإنشاء.
        creator_is_sudo = bool(
            creator and (creator.is_sudo or creator.username.lower() == 'sudo')
        )
        return {
            'id': get_ext_id(instance),
            'username': instance.username,
            'real_name': instance.real_name,
            'phone': instance.phone or '',
            'avatar': instance.avatar or '',
            'ui_preferences': normalize_ui_preferences(getattr(instance, 'ui_preferences', None)),
            'role': role_name,
            'role_id': role_ext_id,
            'is_sudo': bool(instance.is_sudo or instance.username.lower() == 'sudo'),
            'permissions': instance.custom_permissions or {},
            'custom_notification_permissions': (
                instance.custom_notification_permissions
                if isinstance(instance.custom_notification_permissions, dict)
                else None
            ),
            'effective_notification_permissions': instance.get_effective_notification_permissions(),
            'delegatable_permissions': list(instance.delegatable_permissions or []),
            'created_by': None if creator_is_sudo else (get_ext_id(creator) if creator else None),
            'created_by_name': '' if creator_is_sudo else (instance.created_by_name or ''),
            'is_active': bool(instance.is_active),
            'last_active': instance.last_active.isoformat() if instance.last_active else None,
            'last_seen': instance.last_seen.isoformat() if instance.last_seen else None,
            **rank_payload(instance, self.context),
        }


class SizeDefSerializer(serializers.ModelSerializer):
    class Meta:
        model = SizeDef
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'values': instance.values,
        }


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'phone': instance.phone or '',
            'whatsapp_group_link': instance.whatsapp_group_link or '',
        }


class WorkshopSerializer(serializers.ModelSerializer):
    class Meta:
        model = Workshop
        fields = '__all__'

    def to_representation(self, instance):
        types = instance.normalized_types()
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'phone': instance.phone or '',
            'whatsapp_group_link': instance.whatsapp_group_link or '',
            'workshop_type': types,
            'workshop_type_labels': [WORKSHOP_TYPE_LABELS.get(key, key) for key in types],
            'notes': instance.notes or '',
        }


class FabricSerializer(serializers.ModelSerializer):
    class Meta:
        model = Fabric
        fields = '__all__'

    def validate_image(self, value):
        return normalize_image_field(value, 'fabrics', 'صورة الخامة')

    def to_representation(self, instance):
        clean_img = clean_public_image_url(instance.image)
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'description': instance.description or '',
            'unit': instance.unit or 'كيلو',
            'supplier_id': instance.supplier_id_ref or '',
            'intended_part': getattr(instance, 'intended_part', None) or 'all',
            'image': clean_img,
            'image_thumb': thumb_url_for_image_url(clean_img),
            'is_deleted': bool(instance.is_deleted),
        }


class FabricColorSerializer(serializers.ModelSerializer):
    class Meta:
        model = FabricColor
        fields = '__all__'

    def _get_supplier_name_map(self):
        ctx = self.context if isinstance(self.context, dict) else {}
        cached = ctx.get('_supplier_name_map')
        if cached is not None:
            return cached
        mapping = {}
        for row in Supplier.objects.values('id', 'client_id', 'name'):
            name = (row.get('name') or '').strip()
            if not name:
                continue
            mapping[str(row['id'])] = name
            if row.get('client_id'):
                mapping[str(row['client_id']).strip()] = name
        ctx['_supplier_name_map'] = mapping
        return mapping

    def to_representation(self, instance):
        price = float(instance.price_per_unit or 0)
        own_supplier_id = (getattr(instance, 'supplier_id_ref', None) or '').strip()
        parent_supplier_id = (
            (getattr(instance.fabric, 'supplier_id_ref', None) or '').strip()
            if instance.fabric_id
            else ''
        )
        effective_supplier_id = own_supplier_id or parent_supplier_id
        supplier_name = ''
        if effective_supplier_id:
            supplier_name = self._get_supplier_name_map().get(effective_supplier_id, '')
        return {
            'id': get_ext_id(instance),
            'fabric_id': get_ext_id(instance.fabric),
            'color_code': instance.color_code,
            'color_name': instance.color_name or '',
            'hex_code': instance.hex_code or '#64748b',
            'supplier_id': effective_supplier_id,
            'own_supplier_id': own_supplier_id,
            'supplier_name': supplier_name,
            # السعر يُخفى (None) لمن لا يملك صلاحية عرض أسعار الأقمشة.
            'price_per_unit': price if viewer_can_view(self.context, 'view_fabric_prices') else None,
            'quantity': round(float(instance.quantity or 0), 3),
            'reserved_quantity': round(float(instance.reserved_quantity or 0), 3),
        }


class FabricTransactionSerializer(serializers.ModelSerializer):
    class Meta:
        model = FabricTransaction
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'color_id': get_ext_id(instance.color),
            'fabric_id': get_ext_id(instance.fabric),
            'model_id': get_ext_id(instance.model) if instance.model_id else '',
            'model_code_ref': instance.model_code_ref or '',
            'notes': instance.notes or '',
            'operation': instance.operation,
            'amount': round(float(instance.amount or 0), 3),
            'timestamp': instance.timestamp or (instance.created_at.strftime('%Y-%m-%d %H:%M') if instance.created_at else ''),
            # سعر الوحدة التاريخي يُخفى (None) لمن لا يملك صلاحية عرض أسعار الخامات.
            'unit_price_snapshot': (
                float(instance.unit_price_snapshot or 0)
                if viewer_can_view(self.context, 'view_fabric_prices')
                else None
            ),
            'supplier_id': supplier_ext_id(instance),
        }


class FabricCycleCountItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = FabricCycleCountItem
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': instance.pk,
            'session_id': instance.session_id,
            'fabric_color_id': get_ext_id(instance.fabric_color),
            'fabric_color_pk': instance.fabric_color_id,
            'fabric_label': instance.fabric_label or '',
            'system_kg_before': float(instance.system_kg_before or 0),
            'actual_scale_kg': float(instance.actual_scale_kg or 0),
            'variance_kg': float(instance.variance_kg or 0),
            'variance_pct': float(instance.variance_pct or 0),
            'note': instance.note or '',
        }


class FabricCycleCountSessionSerializer(serializers.ModelSerializer):
    items = FabricCycleCountItemSerializer(many=True, read_only=True)

    class Meta:
        model = FabricCycleCountSession
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': instance.pk,
            'title': instance.title or '',
            'note': instance.note or '',
            'total_items_counted': int(instance.total_items_counted or 0),
            'items_with_variance': int(instance.items_with_variance or 0),
            'total_shortage_kg': float(instance.total_shortage_kg or 0),
            'total_surplus_kg': float(instance.total_surplus_kg or 0),
            'created_by': instance.created_by or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'items': FabricCycleCountItemSerializer(
                instance.items.all(), many=True, context=self.context
            ).data,
        }


class CuttingFabricDispositionSerializer(serializers.ModelSerializer):
    class Meta:
        model = CuttingFabricDisposition
        fields = '__all__'

    def to_representation(self, instance):
        dtype = instance.disposition_type or ''
        return {
            'id': instance.pk,
            'model_id': instance.model_id,
            'fabric_color_id': get_ext_id(instance.fabric_color),
            'fabric_color_pk': instance.fabric_color_id,
            'disposition_type': dtype,
            'disposition_type_label': CUTTING_DISPOSITION_TYPE_LABELS.get(dtype, dtype),
            'weight_kg': float(instance.weight_kg or 0),
            'note': instance.note or '',
            'created_by': instance.created_by or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class AccessoryTypeSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccessoryType
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'icon': instance.icon or 'Sparkles',
            'description': instance.description or '',
        }


class AccessorySerializer(serializers.ModelSerializer):
    deficit_quantity = serializers.ReadOnlyField()

    class Meta:
        model = Accessory
        fields = '__all__'

    def validate_image(self, value):
        return normalize_image_field(value, 'accessories', 'صورة الصنف')

    def to_representation(self, instance):
        clean_img = clean_public_image_url(instance.image)
        return {
            'id': get_ext_id(instance),
            'type_id': instance.type_id_ref or 'type-1',
            'type_name': instance.type_name or 'عام',
            'code': instance.code or f"ACC-{instance.id}",
            'name': instance.name,
            'image': clean_img,
            'image_thumb': thumb_url_for_image_url(clean_img),
            'unit': instance.unit or 'قطعة',
            'quantity': round(float(instance.current_stock or 0), 3),
            'reserved_quantity': round(float(instance.reserved_quantity or 0), 3),
            # السعر يُخفى (None) لمن لا يملك صلاحية عرض أسعار الإكسسوارات.
            'price_per_unit': (
                float(instance.price_per_unit or 0)
                if viewer_can_view(self.context, 'view_accessory_prices')
                else None
            ),
            'supplier_id': instance.supplier_id_ref or '',
            'min_threshold': round(float(instance.min_threshold or 0), 3),
            'created_at': instance.created_at_str or '',
            'usage_type': instance.usage_type or 'stock',
            'custom_model_code': instance.custom_model_code or '',
            'target_quantity': round(float(instance.target_quantity or 0), 3),
            'delivered_quantity': round(float(instance.delivered_quantity or 0), 3),
            'withdrawn_for_model': bool(instance.withdrawn_for_model),
            'is_general_consumable': bool(getattr(instance, 'is_general_consumable', False)),
            'deficit_quantity': round(float(instance.deficit_quantity or 0), 3),
            'notes': instance.notes or '',
        }


class AccessoryTransactionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccessoryTransaction
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'accessory_id': get_ext_id(instance.accessory),
            'accessory_code': instance.accessory_code or instance.accessory.code,
            'accessory_name': instance.accessory_name or instance.accessory.name,
            'operation': instance.operation,
            'amount': round(float(instance.amount or 0), 3),
            'model_id': get_ext_id(instance.model) if instance.model_id else '',
            'model_code_ref': instance.model_code_ref or '',
            'notes': instance.notes or '',
            'timestamp': instance.timestamp or (instance.created_at.strftime('%Y-%m-%d %H:%M') if instance.created_at else ''),
            # سعر الوحدة التاريخي يُخفى (None) لمن لا يملك صلاحية عرض أسعار الإكسسوارات.
            'unit_price_snapshot': (
                float(instance.unit_price_snapshot or 0)
                if viewer_can_view(self.context, 'view_accessory_prices')
                else None
            ),
            'supplier_id': supplier_ext_id(instance),
        }


class AccessoryCycleCountItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccessoryCycleCountItem
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': instance.pk,
            'session_id': instance.session_id,
            'accessory_id': get_ext_id(instance.accessory),
            'accessory_pk': instance.accessory_id,
            'accessory_label': instance.accessory_label or '',
            'unit': instance.unit or 'قطعة',
            'system_qty_before': float(instance.system_qty_before or 0),
            'actual_counted_qty': float(instance.actual_counted_qty or 0),
            'variance_qty': float(instance.variance_qty or 0),
            'variance_pct': float(instance.variance_pct or 0),
            'note': instance.note or '',
        }


class AccessoryCycleCountSessionSerializer(serializers.ModelSerializer):
    items = AccessoryCycleCountItemSerializer(many=True, read_only=True)

    class Meta:
        model = AccessoryCycleCountSession
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': instance.pk,
            'title': instance.title or '',
            'note': instance.note or '',
            'total_items_counted': int(instance.total_items_counted or 0),
            'items_with_variance': int(instance.items_with_variance or 0),
            'total_shortage_qty': float(instance.total_shortage_qty or 0),
            'total_surplus_qty': float(instance.total_surplus_qty or 0),
            'created_by': instance.created_by or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'items': AccessoryCycleCountItemSerializer(
                instance.items.all(), many=True, context=self.context
            ).data,
        }


class PurchaseRequestSerializer(serializers.ModelSerializer):
    class Meta:
        model = PurchaseRequest
        fields = '__all__'

    def validate_image(self, value):
        if not value:
            return ''
        return normalize_image_field(value, 'purchase_requests', 'صورة طلب الشراء')

    def to_representation(self, instance):
        model_code = ''
        if instance.model_id and instance.model:
            model_code = instance.model.model_code or ''
        elif instance.model_code_text:
            model_code = instance.model_code_text
        supplier_name = instance.supplier_name or (
            instance.supplier.name if instance.supplier_id and instance.supplier else ''
        )
        return {
            'id': get_ext_id(instance),
            'item_name': instance.item_name or '',
            # لا يوجد أي بديل عشوائي/Unsplash — إن لم تُرفع صورة يرجع نصاً فارغاً تماماً.
            'image': instance.image or '',
            'quantity': float(instance.quantity or 0),
            'unit': instance.unit or 'قطعة',
            'model_id': get_ext_id(instance.model) if instance.model_id else '',
            'model_code': model_code,
            'model_code_text': instance.model_code_text or '',
            'category': instance.category or 'أخرى',
            'notes': instance.notes or '',
            'status': instance.status or 'pending',
            'purchased_price': (
                float(instance.purchased_price)
                if instance.purchased_price is not None
                else None
            ),
            'supplier_id': supplier_ext_id(instance),
            'supplier_name': supplier_name,
            'purchase_notes': instance.purchase_notes or '',
            'purchased_at': (
                timezone.localtime(instance.purchased_at).strftime('%Y-%m-%d %H:%M')
                if instance.purchased_at
                else ''
            ),
            'purchased_at_iso': instance.purchased_at.isoformat() if instance.purchased_at else '',
            'purchased_by': instance.purchased_by or '',
            'created_by': instance.created_by or '',
            'created_at': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'created_at_iso': instance.created_at.isoformat() if instance.created_at else '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class ModelRequirementSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelRequirement
        fields = '__all__'

    def to_representation(self, instance):
        ledger_map = self.context.get('fabric_ledger_map') if isinstance(self.context, dict) else None
        entry = None
        if isinstance(ledger_map, dict):
            entry = ledger_map.get((instance.model_id, instance.color_id))
        else:
            # Fallback only when serialized individually without precomputed map
            from .services_fabric_ledger import compute_fabric_ledger_for_models
            computed = compute_fabric_ledger_for_models([instance.model_id])
            if isinstance(self.context, dict):
                self.context['fabric_ledger_map'] = computed
            entry = computed.get((instance.model_id, instance.color_id))

        planned_val = float(instance.planned_quantity or 0)
        actual_issued = float(entry['actual_net_issued_kg']) if entry else 0.0
        actual_cut = float(entry['actual_cut_kg']) if entry else 0.0
        trims_details_kg = float(entry['trims_details_kg']) if entry else 0.0
        cutting_waste_kg = float(entry['cutting_waste_kg']) if entry else 0.0
        closed_disposition_kg = float(entry['closed_disposition_kg']) if entry else 0.0
        dispositions = list(entry.get('dispositions') or []) if entry else []
        returnable_surplus = float(entry['returnable_surplus_kg']) if entry else 0.0
        color_planned_total = float(entry['planned_kg']) if entry else planned_val
        discrepancy_kg = float(entry['discrepancy_kg']) if entry else round(planned_val - actual_issued, 3)

        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'color_id': get_ext_id(instance.color),
            'part_name': instance.part_name,
            'planned_quantity': planned_val,
            'actual_issued_kg': actual_issued,
            'actual_cut_kg': actual_cut,
            'trims_details_kg': trims_details_kg,
            'cutting_waste_kg': cutting_waste_kg,
            'closed_disposition_kg': closed_disposition_kg,
            'dispositions': dispositions,
            'returnable_surplus_kg': returnable_surplus,
            'color_planned_total_kg': color_planned_total,
            'discrepancy_kg': discrepancy_kg,
            # سعر الوحدة التاريخي يُخفى (None) لمن لا يملك صلاحية عرض أسعار الخامات.
            'unit_price_snapshot': (
                float(instance.unit_price_snapshot or 0)
                if viewer_can_view(self.context, 'view_fabric_prices')
                else None
            ),
        }


class ModelAccessorySerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelAccessory
        fields = '__all__'

    def validate_image(self, value):
        return normalize_image_field(value, 'model-accessories', 'صورة الإكسسوار')

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'target_type': instance.target_type or 'shirt',
            'piece_consumption': round(float(instance.piece_consumption if instance.piece_consumption is not None else 1), 3),
            'planned_quantity': round(float(instance.planned_quantity or 0), 3),
            'accessory_id': instance.accessory_id_ref or None,
            'accessory_code': instance.accessory_code or '',
            'accessory_name': instance.accessory_name,
            'unit': instance.unit or 'قطعة',
            'image': clean_public_image_url(instance.image),
            # حالة صرف الإكسسوار الفعلي من مخزن الإكسسوارات.
            'is_issued': bool(instance.is_issued),
            'issued_quantity': round(float(instance.issued_quantity or 0), 3),
            'issued_to': instance.issued_to or '',
            'issued_at': instance.issued_at or '',
            'issued_by': instance.issued_by or '',
            'source_group_id': instance.source_group_id or '',
            'source_group_name': instance.source_group_name or '',
            # سعر الوحدة التاريخي يُخفى (None) لمن لا يملك صلاحية عرض أسعار الإكسسوارات.
            'unit_price_snapshot': (
                float(instance.unit_price_snapshot or 0)
                if viewer_can_view(self.context, 'view_accessory_prices')
                else None
            ),
        }


def sanitize_timeline_details(raw_details, context) -> dict:
    """ينقّي تفاصيل تايم لاين الموديل من التكاليف المالية لمن لا يملك صلاحية القسم."""
    details = dict(raw_details) if isinstance(raw_details, dict) else {}
    can_view_printing = viewer_can_view(context, 'view_printing_prices', 'view_printing_costs')
    can_view_sewing = viewer_can_view(context, 'view_sewing_prices')
    can_view_assembly = viewer_can_view(context, 'view_assembly_prices')
    phase = str(details.get('phase_type') or '')
    if 'print' in phase:
        cost_allowed = can_view_printing
    elif 'sewing' in phase:
        cost_allowed = can_view_sewing
    elif any(key in phase for key in ('finishing', 'ironing', 'assembly', 'packaging', 'dest', 'material')):
        cost_allowed = can_view_assembly
    else:
        cost_allowed = can_view_printing or can_view_sewing or can_view_assembly
    if not cost_allowed:
        for sensitive_key in ('cost_per_piece', 'total_cost', 'price_per_unit', 'print_cost'):
            details.pop(sensitive_key, None)
    return details


class ModelTimelineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelTimeline
        fields = '__all__'

    def to_representation(self, instance):
        ts = instance.timestamp_str or (instance.timestamp.strftime('%Y-%m-%d %H:%M') if instance.timestamp else '')
        details = sanitize_timeline_details(instance.details, self.context)
        return {
            'id': get_ext_id(instance),
            'stage': instance.stage,
            'title': instance.title or instance.stage,
            'description': instance.notes or '',
            'notes': instance.notes or '',
            'user_name': instance.user or 'النظام',
            'user': instance.user or 'النظام',
            'timestamp': ts,
            'details': details,
        }


class CuttingSpreadLayerSerializer(serializers.ModelSerializer):
    class Meta:
        model = CuttingSpreadLayer
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'spread_id': get_ext_id(instance.spread),
            'color_name': instance.color_name,
            'colorName': instance.color_name,
            'layers_count': int(instance.layers_count or 0),
            'layersCount': int(instance.layers_count or 0),
            'layer_weight': float(instance.layer_weight or 0),
            'layerWeight': float(instance.layer_weight or 0),
            'pieces_count': int(instance.pieces_count or 0),
            'piecesCount': int(instance.pieces_count or 0),
            'shade_degree': instance.shade_degree or '',
            'shadeDegree': instance.shade_degree or '',
            'notes': instance.notes or '',
        }


class CuttingRecordSerializer(serializers.ModelSerializer):
    color_layers = CuttingSpreadLayerSerializer(many=True, read_only=True)

    class Meta:
        model = CuttingRecord
        fields = '__all__'

    def to_representation(self, instance):
        ts = instance.created_at_str or (instance.created_at.strftime('%Y-%m-%d %H:%M') if instance.created_at else '')
        layers_qs = list(instance.color_layers.all())
        layers_data = CuttingSpreadLayerSerializer(layers_qs, many=True).data

        # Build human-readable summary of colors & layers in this spread
        if layers_data:
            colors_summary = ' + '.join(
                f"{item['color_name']} ({item['layers_count']} راق)"
                for item in layers_data
            )
            total_layers = sum(int(item['layers_count'] or 0) for item in layers_data)
        else:
            colors_summary = instance.fabric_color or ''
            total_layers = int(instance.layers_count or 0)

        grp_obj = getattr(instance, 'routing_group', None) if instance.routing_group_id else None
        piece_obj = getattr(instance, 'routing_piece', None) if instance.routing_piece_id else None

        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'spread_number': int(instance.spread_number or 1),
            'spreadNumber': int(instance.spread_number or 1),
            'part_type': instance.part_type or 'shirt',
            'partType': instance.part_type or 'shirt',
            'routing_group_id': instance.routing_group_id,
            'routingGroupId': instance.routing_group_id,
            'routing_group_name': grp_obj.name if grp_obj else '',
            'routing_piece_id': instance.routing_piece_id,
            'routingPieceId': instance.routing_piece_id,
            'routing_piece_name': piece_obj.name if piece_obj else '',
            'is_sub_cut': bool(instance.is_sub_cut),
            'isSubCut': bool(instance.is_sub_cut),
            'sub_cut_label': instance.sub_cut_label or '',
            'subCutLabel': instance.sub_cut_label or '',
            'spreader_name': instance.spreader_name or '',
            'spreaderName': instance.spreader_name or '',
            'cutter_name': instance.cutter_name or '',
            'cutterName': instance.cutter_name or '',
            'color_name': colors_summary or instance.fabric_color or '',
            'colorName': colors_summary or instance.fabric_color or '',
            'color_layers': layers_data,
            'colorLayers': layers_data,
            'layers_count': total_layers,
            'layersCount': total_layers,
            'pieces_per_layer': int(instance.pieces_per_layer or 0),
            'piecesPerLayer': int(instance.pieces_per_layer or 0),
            'layer_weight': float(instance.layer_weight or 0),
            'layerWeight': float(instance.layer_weight or 0),
            'pieces_count': int(instance.pieces_count or (total_layers * int(instance.pieces_per_layer or 0))),
            'piecesCount': int(instance.pieces_count or (total_layers * int(instance.pieces_per_layer or 0))),
            'shade_degree': instance.shade_degree or '',
            'shadeDegree': instance.shade_degree or '',
            'notes': instance.notes or '',
            'created_at': ts,
        }


class QCRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = QCRecord
        fields = '__all__'

    def to_representation(self, instance):
        ts = instance.created_at_str or (instance.created_at.strftime('%Y-%m-%d %H:%M') if instance.created_at else '')
        rp_obj = getattr(instance, 'routing_piece', None) if instance.routing_piece_id else None
        rp_group = getattr(rp_obj, 'group', None) if (rp_obj and rp_obj.group_id) else None
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'stage': instance.stage,
            'part_type': instance.part_type or 'shirt',
            'partType': instance.part_type or 'shirt',
            'routing_piece_id': instance.routing_piece_id,
            'routingPieceId': instance.routing_piece_id,
            'routing_piece_name': rp_obj.name if rp_obj else '',
            'routing_group_id': rp_obj.group_id if rp_obj else None,
            'routingGroupId': rp_obj.group_id if rp_obj else None,
            'routing_group_name': rp_group.name if rp_group else '',
            'routing_step_index': instance.routing_step_index,
            'routingStepIndex': instance.routing_step_index,
            'cycle_number': int(instance.cycle_number or 1),
            'cycleNumber': int(instance.cycle_number or 1),
            'color_name': instance.color_name or '',
            'size': instance.size or '',
            'pieces_cut': int(instance.pieces_cut or 0),
            'good_qty': int(instance.counted_pieces or 0),
            'defect_qty': int(instance.defect_pieces or 0),
            'defect_notes': instance.notes or '',
            'counted_pieces': int(instance.counted_pieces or 0),
            'defect_pieces': int(instance.defect_pieces or 0),
            'notes': instance.notes or '',
            'inspector_name': instance.checked_by or 'مراقب الجودة',
            'created_at': ts,
        }


class PrintDispatchSerializer(serializers.ModelSerializer):
    is_overdue = serializers.ReadOnlyField()

    class Meta:
        model = PrintDispatch
        fields = '__all__'

    def to_representation(self, instance):
        cost = float(instance.cost_per_piece or 0)
        pcs = int(instance.pieces_count or 0)
        received = int(instance.received_pieces or 0)
        effective_received = pcs if (received == 0 and pcs > 0 and instance.status in ('تم الاستلام', 'تم الاستلام بالمصنع')) else received
        can_view_costs = viewer_can_view(self.context, 'view_printing_prices', 'view_printing_costs')
        disp_at = instance.dispatched_at_str or (instance.dispatch_date.isoformat() if instance.dispatch_date else '')
        rec_at = instance.received_at_str or (instance.received_date.isoformat() if instance.received_date else None)
        rp_obj = getattr(instance, 'routing_piece', None) if instance.routing_piece_id else None
        rp_group = getattr(rp_obj, 'group', None) if (rp_obj and rp_obj.group_id) else None
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'shop_name': instance.print_house,
            'workshop_id': workshop_ext_id(instance),
            'piece_type': instance.piece_type or 'shirt',
            'piece_label': instance.piece_label or (rp_obj.name if rp_obj else instance.get_piece_type_display()),
            'routing_piece_id': instance.routing_piece_id,
            'routingPieceId': instance.routing_piece_id,
            'routing_piece_name': rp_obj.name if rp_obj else '',
            'routing_group_id': rp_obj.group_id if rp_obj else None,
            'routingGroupId': rp_obj.group_id if rp_obj else None,
            'routing_group_name': rp_group.name if rp_group else '',
            'routing_step_index': instance.routing_step_index,
            'routingStepIndex': instance.routing_step_index,
            'cycle_number': int(instance.cycle_number or 1),
            'cycleNumber': int(instance.cycle_number or 1),
            'print_location': instance.print_location or '',
            'print_details': instance.print_details or '',
            'dispatched_at': disp_at,
            'expected_delivery_date': to_date_str(instance.expected_delivery_date),
            'pieces_count': pcs,
            'received_pieces': received,
            'remaining_pieces': max(0, pcs - received),
            'receive_history': instance.receive_history if isinstance(instance.receive_history, list) else [],
            'print_type': instance.print_type or 'سلك سكرين مائي',
            # تكاليف الطباعة تُخفى (None) لمن لا يملك صلاحية عرضها وتُحسب دائماً على المستلم الفعلي.
            'cost_per_piece': cost if can_view_costs else None,
            'total_cost': round(cost * effective_received, 2) if can_view_costs else None,
            'notes': instance.notes or '',
            'status': instance.status,
            'received_at': rec_at,
            'is_overdue': instance.is_overdue,
        }


class SewingDispatchSerializer(serializers.ModelSerializer):
    is_overdue = serializers.ReadOnlyField()

    class Meta:
        model = SewingDispatch
        fields = '__all__'

    def to_representation(self, instance):
        disp_at = instance.dispatched_at_str or (instance.dispatched_date.isoformat() if instance.dispatched_date else '')
        rec_at = instance.received_at_str or (instance.received_date.isoformat() if instance.received_date else None)
        can_view_prices = viewer_can_view(self.context, 'view_sewing_prices')
        pcs = int(instance.pieces_count or 0)
        received = int(instance.received_pieces or 0)
        effective_received = pcs if (received == 0 and pcs > 0 and instance.status in ('تم الاستلام', 'تم الاستلام بالمصنع')) else received
        cost = float(instance.cost_per_piece or 0)
        # القاعدة المحاسبية المؤكدة: تكلفة المكن تُحسب دائماً على القطع المستلمة فعلياً.
        total = round(cost * effective_received, 2)
        rg_obj = getattr(instance, 'routing_group', None) if instance.routing_group_id else None
        rp_obj = getattr(instance, 'routing_piece', None) if instance.routing_piece_id else None
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'workshop_name': instance.workshop_name,
            'workshop_id': workshop_ext_id(instance),
            'pieces_count': pcs,
            'received_pieces': received,
            'remaining_pieces': max(0, pcs - received),
            'receive_history': instance.receive_history if isinstance(instance.receive_history, list) else [],
            'dispatched_at': disp_at,
            'expected_delivery_date': to_date_str(instance.expected_delivery_date),
            'status': instance.status,
            'piece_type': instance.piece_type or 'shirt',
            'piece_label': (
                instance.piece_label
                or (rg_obj.name if rg_obj else '')
                or (rp_obj.name if rp_obj else '')
                or instance.get_piece_type_display()
            ),
            'routing_group_id': instance.routing_group_id,
            'routingGroupId': instance.routing_group_id,
            'routing_group_name': rg_obj.name if rg_obj else '',
            'routing_piece_id': instance.routing_piece_id,
            'routingPieceId': instance.routing_piece_id,
            'routing_piece_name': rp_obj.name if rp_obj else '',
            'received_at': rec_at,
            'notes': instance.notes or '',
            'is_overdue': instance.is_overdue,
            # أسعار ورش المكن تُخفى (None) لمن لا يملك صلاحية عرضها.
            'cost_per_piece': cost if can_view_prices else None,
            'total_cost': total if can_view_prices else None,
        }


class AppNotificationSerializer(serializers.ModelSerializer):
    class Meta:
        model = AppNotification
        fields = '__all__'


class ModelRoutingStepSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelRoutingStep
        fields = ['id', 'step_index', 'stage_key', 'cycle_number', 'source_node_id', 'label']


class ModelRoutingPieceSerializer(serializers.ModelSerializer):
    steps = ModelRoutingStepSerializer(many=True, read_only=True)
    group_name = serializers.SerializerMethodField()

    class Meta:
        model = ModelRoutingPiece
        fields = [
            'id', 'group_id', 'group_name', 'name', 'sort_order',
            'current_step_index', 'canvas_layout', 'steps',
        ]

    def get_group_name(self, obj):
        return obj.group.name if obj.group_id and obj.group else ''


class ModelRoutingGroupSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelRoutingGroup
        fields = ['id', 'name', 'garment_type', 'sort_order']


class ModelItemSerializer(serializers.ModelSerializer):
    accessories = ModelAccessorySerializer(many=True, read_only=True)
    timeline = ModelTimelineSerializer(many=True, read_only=True)

    class Meta:
        model = ModelItem
        fields = '__all__'

    def validate_image(self, value):
        return normalize_image_field(value, 'models', 'صورة الموديل')

    def to_representation(self, instance):
        from .services import model_part_summary
        from .services_routing import build_model_routing_summary
        from .services_tasks import get_active_blocking_tasks, serialize_blocking_task
        parts_info = model_part_summary(instance)
        cuts_by_model = self.context.get('routing_cuts_by_model')
        qcs_by_model = self.context.get('routing_qcs_by_model')
        prints_by_model = self.context.get('routing_prints_by_model')
        sewings_by_model = self.context.get('routing_sewings_by_model')
        blocking_by_model = self.context.get('blocking_tasks_by_model')
        if blocking_by_model is not None:
            active_holds = [
                serialize_blocking_task(t) for t in blocking_by_model.get(instance.pk, [])
            ]
        else:
            active_holds = [
                serialize_blocking_task(t) for t in get_active_blocking_tasks(instance)
            ]
        routing_summary = build_model_routing_summary(
            instance,
            prefetched_cuts=cuts_by_model.get(instance.pk, []) if cuts_by_model is not None else None,
            prefetched_qc=qcs_by_model.get(instance.pk, []) if qcs_by_model is not None else None,
            prefetched_prints=prints_by_model.get(instance.pk, []) if prints_by_model is not None else None,
            prefetched_sewings=sewings_by_model.get(instance.pk, []) if sewings_by_model is not None else None,
        )
        # Raw per-part stages: parts without an explicit stage are omitted on
        # purpose so the client can keep its own legacy fallback instead of
        # being told that every part is still in cutting.
        raw_stages = instance.part_stages if isinstance(instance.part_stages, dict) else {}
        part_stages = {
            part: stage
            for part, stage in raw_stages.items()
            if stage in PART_STAGE_ORDER
        }
        factory_obj = getattr(instance, 'factory', None)
        factory_ext_id = get_ext_id(factory_obj) if factory_obj else None
        clean_img = clean_public_image_url(instance.image)
        factory_logo = clean_public_image_url(factory_obj.logo_url) if factory_obj else ''
        return {
            'id': get_ext_id(instance),
            'model_code': instance.model_code,
            'image': clean_img,
            'image_thumb': thumb_url_for_image_url(clean_img),
            'model_type': instance.model_type or 'أولادي',
            'factory': factory_ext_id,
            'factory_id': factory_ext_id,
            'factory_name': factory_obj.name if factory_obj else '',
            'factory_logo_url': factory_logo,
            'factory_subtitle': (getattr(factory_obj, 'subtitle', '') or '') if factory_obj else '',
            'factory_phone': (getattr(factory_obj, 'phone', '') or '') if factory_obj else '',
            'factory_address': (getattr(factory_obj, 'address', '') or '') if factory_obj else '',
            'factory_invoice_note': (getattr(factory_obj, 'invoice_note', '') or '') if factory_obj else '',
            'status': instance.status,
            'size_category_id': instance.size_category_id or '',
            'main_marker_url': instance.main_marker_url or '',
            'print_marker_url': instance.print_marker_url or '',
            'target_cut_quantity': int(instance.target_cut_quantity or 0),
            'actual_cut_count': int(instance.total_cut_pieces or 0),
            'total_cut_pieces': int(instance.total_cut_pieces or 0),
            'garment_parts': instance.garment_parts or [],
            'garment_composition': instance.garment_composition or 'two_pieces',
            'parts': parts_info['parts'],
            'cut_summary': parts_info['cut_summary'],
            'qc_summary': parts_info['qc_summary'],
            'sewing_available': parts_info['sewing_available'],
            'completed_sets': parts_info['completed_sets'],
            'finished_good_sets': parts_info['finished_good_sets'],
            'photography_outstanding_qty': parts_info['photography_outstanding_qty'],
            'part_stages': part_stages,
            'part_stages_detail': {
                part: {
                    'stage': stage,
                    'stage_label': PART_STAGE_LABELS.get(stage, stage),
                }
                for part, stage in part_stages.items()
            },
            'cut_shirt_pieces': int(instance.cut_shirt_pieces or 0),
            'cut_pants_pieces': int(instance.cut_pants_pieces or 0),
            'cut_jacket_pieces': int(instance.cut_jacket_pieces or 0),
            'qc_shirt_pieces': int(instance.qc_shirt_pieces or 0),
            'qc_pants_pieces': int(instance.qc_pants_pieces or 0),
            'qc_jacket_pieces': int(instance.qc_jacket_pieces or 0),
            'cutter_name': instance.cutter_name or '',
            'spreader_name': instance.spreader_name or '',
            'count_before_print': instance.count_before_print,
            'count_after_print': instance.count_after_print,
            'count_after_sewing': instance.count_after_sewing,
            'print_house_name': instance.print_house or '',
            'print_house': instance.print_house or '',
            # سعر الطباعة للقطعة يُخفى (None) لمن لا يملك صلاحية عرض تكاليف الطباعة.
            'print_cost': (
                float(instance.print_cost_per_piece or 0)
                if viewer_can_view(self.context, 'view_printing_prices', 'view_printing_costs')
                else None
            ),
            'print_expected_date': instance.print_expected_date.isoformat() if instance.print_expected_date else None,
            'sewing_workshop': instance.sewing_workshop or '',
            'sewing_expected_date': instance.sewing_expected_date.isoformat() if instance.sewing_expected_date else None,
            'sewing_pieces_count': int(instance.sewing_pieces_count or 0),
            'sewing_shirt_workshop': instance.sewing_shirt_workshop or '',
            'sewing_shirt_expected_date': instance.sewing_shirt_expected_date.isoformat() if instance.sewing_shirt_expected_date else None,
            'sewing_shirt_status': instance.sewing_shirt_status or 'ready',
            'sewing_shirt_pieces': int(instance.sewing_shirt_pieces or 0),
            'sewing_pants_workshop': instance.sewing_pants_workshop or '',
            'sewing_pants_expected_date': instance.sewing_pants_expected_date.isoformat() if instance.sewing_pants_expected_date else None,
            'sewing_pants_status': instance.sewing_pants_status or 'ready',
            'sewing_pants_pieces': int(instance.sewing_pants_pieces or 0),
            'design_notes': instance.design_notes or '',
            'notes_shirt': instance.notes_shirt or '',
            'notes_pants': instance.notes_pants or '',
            'notes_jacket': instance.notes_jacket or '',
            'colored_at': instance.colored_at or None,
            'cut_at': instance.cut_at or None,
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'is_deleted': bool(instance.is_deleted),
            'routing_mode': routing_summary['routing_mode'],
            'routing_groups': routing_summary['routing_groups'],
            'routing_pieces': routing_summary['routing_pieces'],
            'routing_pieces_summary': routing_summary['routing_pieces_summary'],
            'routing_cutting_units': routing_summary['routing_cutting_units'],
            'routing_sewing_units': routing_summary['routing_sewing_units'],
            'routing_live_tracker': routing_summary['routing_live_tracker'],
            'active_stage_holds': active_holds,
            'accessories_ready_for_sewing': bool(getattr(instance, 'accessories_ready_for_sewing', False)),
            'accessories_ready_confirmed_by': getattr(instance, 'accessories_ready_confirmed_by', '') or '',
            'accessories_ready_confirmed_at': (
                instance.accessories_ready_confirmed_at.isoformat()
                if getattr(instance, 'accessories_ready_confirmed_at', None)
                else None
            ),
            'entered_sewing_without_accessories_confirmation': bool(
                getattr(instance, 'entered_sewing_without_accessories_confirmation', False)
            ),
            'sewing_accessories_override_by': getattr(instance, 'sewing_accessories_override_by', '') or '',
            'sewing_accessories_override_at': (
                instance.sewing_accessories_override_at.isoformat()
                if getattr(instance, 'sewing_accessories_override_at', None)
                else None
            ),
            'sewing_accessories_override_reason': getattr(instance, 'sewing_accessories_override_reason', '') or '',
            'timeline': ModelTimelineSerializer(instance.timeline.all(), many=True, context=self.context).data,
            'accessories': ModelAccessorySerializer(instance.accessories.all(), many=True, context=self.context).data,
            'fabric_dispositions': CuttingFabricDispositionSerializer(
                instance.fabric_dispositions.all(), many=True, context=self.context
            ).data,
        }


class PackagingRequirementSerializer(serializers.ModelSerializer):
    class Meta:
        model = PackagingRequirement
        fields = '__all__'

    def to_representation(self, instance):
        steps = {
            'sent_to_photo': to_date_str(instance.sent_to_photo_date) or None,
            'received_from_photo': to_date_str(instance.received_from_photo_date) or None,
            'sent_to_print_cards': to_date_str(instance.sent_to_print_cards_date) or None,
            'received_printed_cards': to_date_str(instance.received_printed_cards_date) or None,
        }
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'model_code': instance.model.model_code,
            'sent_to_photo_date': steps['sent_to_photo'],
            'received_from_photo_date': steps['received_from_photo'],
            'sent_to_print_cards_date': steps['sent_to_print_cards'],
            'received_printed_cards_date': steps['received_printed_cards'],
            'photography_sent_qty': int(instance.photography_sent_qty or 0),
            'photography_received_qty': int(instance.photography_received_qty or 0),
            'photography_outstanding_qty': instance.photography_outstanding_qty,
            'photography_shortage': instance.photography_shortage,
            'steps': steps,
            'missing_steps': instance.missing_steps,
            'is_complete': instance.is_complete,
            'notes': instance.notes or '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class ModelSecondaryRequirementSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelSecondaryRequirement
        fields = '__all__'

    def to_representation(self, instance):
        model = instance.model
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(model),
            'model_code': model.model_code,
            'model_type': model.model_type or '',
            'model_status': model.status or '',
            'model_image': model.image or '',
            # 1. التصوير
            'photo_status': instance.photo_status or 'not_started',
            'photo_sent_qty': int(instance.photo_sent_qty or 0),
            'photo_studio_name': instance.photo_studio_name or '',
            'photo_sent_date': to_date_str(instance.photo_sent_date) or None,
            'photo_received_date': to_date_str(instance.photo_received_date) or None,
            'photo_received_qty': int(instance.photo_received_qty or 0),
            'photo_outstanding_qty': instance.photo_outstanding_qty,
            'photo_shortage': instance.photo_shortage,
            'photo_notes': instance.photo_notes or '',
            # 2. ورق التصوير
            'photo_paper_status': instance.photo_paper_status or 'not_started',
            'photo_paper_printer_name': instance.photo_paper_printer_name or '',
            'photo_paper_requested_qty': int(instance.photo_paper_requested_qty or 0),
            'photo_paper_sent_date': to_date_str(instance.photo_paper_sent_date) or None,
            'photo_paper_received_date': to_date_str(instance.photo_paper_received_date) or None,
            'photo_paper_received_qty': int(instance.photo_paper_received_qty or 0),
            'photo_paper_notes': instance.photo_paper_notes or '',
            # 3. الباركود
            'barcode_status': instance.barcode_status or 'not_started',
            'barcode_requested_qty': int(instance.barcode_requested_qty or 0),
            'barcode_ordered_date': to_date_str(instance.barcode_ordered_date) or None,
            'barcode_received_date': to_date_str(instance.barcode_received_date) or None,
            'barcode_notes': instance.barcode_notes or '',
            # 3. الكروت (تجهيز ولصق الباركود — عمال)
            'cards_status': instance.cards_status or 'not_started',
            'cards_printer_name': instance.cards_printer_name or '',
            'cards_employee_name': instance.cards_printer_name or '',
            'cards_requested_qty': int(instance.cards_requested_qty or 0),
            'cards_ordered_date': to_date_str(instance.cards_ordered_date) or None,
            'cards_received_date': to_date_str(instance.cards_received_date) or None,
            'cards_received_qty': int(instance.cards_received_qty or 0),
            'cards_notes': instance.cards_notes or '',
            # ملخص عام
            'is_all_complete': instance.is_all_complete,
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


def _resolve_finishing_sewing_workshop_name(instance, dispatches_by_model=None) -> str:
    """Resolves the sewing workshop name(s) for a FinishingRecord with zero N+1 when prefetched."""
    model = instance.model
    dispatches = None
    if isinstance(dispatches_by_model, dict):
        dispatches = dispatches_by_model.get(instance.model_id, [])
    else:
        prefetched = getattr(model, '_prefetched_objects_cache', None) or {}
        if 'sewing_dispatches' in prefetched:
            dispatches = list(prefetched['sewing_dispatches'])
        else:
            dispatches = list(
                SewingDispatch.objects.filter(model_id=instance.model_id).only(
                    'workshop_name', 'piece_type', 'piece_label', 'routing_group_id', 'routing_piece_id'
                )
            )

    def _norm_part(raw: str) -> str:
        s = str(raw or '').strip().lower()
        if not s:
            return ''
        if s in ('pants', 'pant', 'trouser', 'trousers') or 'بنطلون' in s or 'بنطال' in s or 'شورت' in s:
            return 'pants'
        if s == 'jacket' or 'جاكيت' in s or 'معطف' in s or 'سويت' in s:
            return 'jacket'
        if s == 'single' or 'قطعة واحدة' in s or 'قطعه واحده' in s or 'كامل' in s:
            return 'single'
        if s in ('shirt', 'tshirt', 't-shirt', 'tee') or 'تيشرت' in s or 'تيشيرت' in s or 'قميص' in s:
            return 'shirt'
        return s

    def _unique_names(items):
        seen = set()
        out = []
        for d in items:
            w = str(getattr(d, 'workshop_name', '') or '').strip()
            if not w:
                continue
            k = w.lower()
            if k not in seen:
                seen.add(k)
                out.append(w)
        return ' / '.join(out)

    scoped = []
    if dispatches:
        if getattr(instance, 'routing_group_id', None):
            scoped = [d for d in dispatches if getattr(d, 'routing_group_id', None) == instance.routing_group_id]
        if not scoped and getattr(instance, 'routing_piece_id', None):
            scoped = [d for d in dispatches if getattr(d, 'routing_piece_id', None) == instance.routing_piece_id]
        if not scoped and instance.piece_label:
            lbl_lower = str(instance.piece_label).strip().lower()
            scoped = [
                d for d in dispatches
                if str(getattr(d, 'piece_label', '') or '').strip().lower() == lbl_lower
                or str(getattr(d, 'piece_type', '') or '').strip().lower() == lbl_lower
            ]
        if not scoped:
            norm_inst = _norm_part(instance.part_type or instance.piece_label)
            if norm_inst:
                scoped = [
                    d for d in dispatches
                    if _norm_part(getattr(d, 'piece_type', '') or getattr(d, 'piece_label', '')) == norm_inst
                ]
        if not scoped:
            scoped = dispatches
        joined = _unique_names(scoped)
        if joined:
            return joined

    norm_part = _norm_part(instance.part_type or instance.piece_label)
    if norm_part == 'shirt' and getattr(model, 'sewing_shirt_workshop', None):
        return str(model.sewing_shirt_workshop).strip()
    if norm_part == 'pants' and getattr(model, 'sewing_pants_workshop', None):
        return str(model.sewing_pants_workshop).strip()
    if getattr(model, 'sewing_workshop', None):
        return str(model.sewing_workshop).strip()
    fallback_parts = [
        str(v).strip()
        for v in (getattr(model, 'sewing_shirt_workshop', None), getattr(model, 'sewing_pants_workshop', None))
        if v and str(v).strip()
    ]
    return ' / '.join(dict.fromkeys(fallback_parts))


def _fallback_finishing_pieces_count(instance) -> int:
    stored = int(getattr(instance, 'pieces_count', 0) or 0)
    if stored > 0:
        return stored
    from .services_stages import _model_part_pieces
    return int(_model_part_pieces(instance.model, instance.part_type) or 0)


class FinishingRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = FinishingRecord
        fields = '__all__'

    def to_representation(self, instance):
        can_view_prices = viewer_can_view(self.context, 'view_assembly_prices')
        log_counts_map = self.context.get('finishing_log_counts') if isinstance(self.context, dict) else None
        if isinstance(log_counts_map, dict):
            days_cnt, entries_cnt = log_counts_map.get(instance.pk, (0, 0))
        elif hasattr(instance, '_logged_days_count') and hasattr(instance, '_total_logged_entries'):
            days_cnt = int(getattr(instance, '_logged_days_count') or 0)
            entries_cnt = int(getattr(instance, '_total_logged_entries') or 0)
        else:
            from django.db.models import Count as _Count
            agg = FinishingDailyProductionEntry.objects.filter(finishing_record_id=instance.pk).aggregate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )
            days_cnt = int(agg.get('days') or 0)
            entries_cnt = int(agg.get('entries') or 0)

        dispatches_by_model = (
            self.context.get('routing_sewings_by_model')
            if isinstance(self.context, dict)
            else None
        )
        sewing_workshop_name = _resolve_finishing_sewing_workshop_name(
            instance, dispatches_by_model=dispatches_by_model
        )

        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'model_code': instance.model.model_code,
            'part_type': instance.part_type or 'shirt',
            'piece_label': instance.piece_label or instance.get_part_type_display(),
            'routing_group_id': instance.routing_group_id,
            'routing_piece_id': instance.routing_piece_id,
            'pieces_count': _fallback_finishing_pieces_count(instance),
            'daily_log_reminder_enabled': bool(instance.daily_log_reminder_enabled),
            'logged_days_count': int(days_cnt),
            'total_logged_entries': int(entries_cnt),
            'sewing_workshop_name': sewing_workshop_name,
            'vendor_name': instance.vendor_name or '',
            'workshop_id': workshop_ext_id(instance),
            'entry_date': to_date_str(instance.entry_date) or None,
            'expected_exit_date': to_date_str(instance.expected_exit_date) or None,
            'actual_exit_date': to_date_str(instance.actual_exit_date) or None,
            'status': 'تم الاستلام' if instance.is_received else 'في التشطيب',
            'is_received': instance.is_received,
            'is_overdue': instance.is_overdue,
            'notes': instance.notes or '',
            'defects_matrix': instance.defects_matrix if isinstance(instance.defects_matrix, dict) else {},
            'total_repairs': int(instance.total_repairs or 0),
            'total_scrap': int(instance.total_scrap or 0),
            'total_shortages': int(instance.total_shortages or 0),
            # أسعار التشطيب تُخفى (None) لمن لا يملك صلاحية عرض أسعار الأسمبلي.
            'cost_per_piece': float(instance.cost_per_piece or 0) if can_view_prices else None,
            'total_cost': float(instance.total_cost or 0) if can_view_prices else None,
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


def _resolve_assembly_previous_workshop_name(
    instance,
    *,
    finishings_by_model=None,
    ironings_by_model=None,
    dispatches_by_model=None,
) -> str:
    """
    يحدد اسم الجهة/الورشة السابقة لسجل مرحلة أسمبلي:
    - للمكواة (ironing): جهة التشطيب للقطعة/المجموعة -> وإلا ورشة المكن / الخياطة.
    - للتعبئة والتغليف (packaging): جهة المكواة -> وإلا جهة التشطيب -> وإلا ورشة المكن / الخياطة.
    """
    model = instance.model

    def _norm_part(val: str) -> str:
        s = str(val or '').strip().lower()
        if not s:
            return ''
        if s in ('shirt', 'tshirt', 't-shirt', 'tee') or 'تيشرت' in s or 'تيشيرت' in s or 'قميص' in s:
            return 'shirt'
        if s in ('pants', 'pant', 'trousers') or 'بنطلون' in s or 'بنطال' in s or 'شورت' in s:
            return 'pants'
        if s == 'jacket' or 'جاكيت' in s or 'سويت' in s:
            return 'jacket'
        if s == 'single' or 'قطعة واحدة' in s or 'كامل' in s:
            return 'single'
        return s

    def _unique_vendors(rows) -> str:
        seen = set()
        out = []
        for r in rows:
            name = str(getattr(r, 'vendor_name', '') or '').strip()
            if not name:
                continue
            key = name.lower()
            if key not in seen:
                seen.add(key)
                out.append(name)
        return ' / '.join(out)

    def _match_scoped(rows):
        if not rows:
            return []
        if getattr(instance, 'routing_group_id', None):
            scoped = [r for r in rows if getattr(r, 'routing_group_id', None) == instance.routing_group_id]
            if scoped:
                return scoped
        if getattr(instance, 'routing_piece_id', None):
            scoped = [r for r in rows if getattr(r, 'routing_piece_id', None) == instance.routing_piece_id]
            if scoped:
                return scoped
        if instance.part_type:
            pt_lower = str(instance.part_type).strip().lower()
            scoped = [r for r in rows if str(getattr(r, 'part_type', '') or '').strip().lower() == pt_lower]
            if scoped:
                return scoped
            norm_inst = _norm_part(instance.part_type or instance.piece_label)
            if norm_inst:
                scoped = [
                    r for r in rows
                    if _norm_part(getattr(r, 'part_type', '') or getattr(r, 'piece_label', '')) == norm_inst
                ]
                if scoped:
                    return scoped
        return rows

    if finishings_by_model is not None:
        fin_rows = list(finishings_by_model.get(instance.model_id, ()))
    else:
        fin_rows = list(FinishingRecord.objects.filter(model_id=instance.model_id).order_by('id'))

    if instance.stage == 'packaging':
        if ironings_by_model is not None:
            iron_rows = list(ironings_by_model.get(instance.model_id, ()))
        else:
            iron_rows = list(
                AssemblyStageRecord.objects.filter(model_id=instance.model_id, stage='ironing').order_by('id')
            )
        iron_names = _unique_vendors(iron_rows)
        if iron_names:
            return iron_names
        fin_names = _unique_vendors(fin_rows)
        if fin_names:
            return fin_names
    elif instance.stage == 'ironing':
        fin_names = _unique_vendors(_match_scoped(fin_rows))
        if fin_names:
            return fin_names

    return _resolve_finishing_sewing_workshop_name(instance, dispatches_by_model=dispatches_by_model)


def _fallback_assembly_pieces_count(instance) -> int:
    stored = int(getattr(instance, 'pieces_count', 0) or 0)
    if stored > 0:
        return stored
    if instance.stage == 'ironing' and instance.part_type:
        from .services_stages import _model_part_pieces
        return int(_model_part_pieces(instance.model, instance.part_type) or 0)
    if instance.stage == 'packaging':
        from .services_stages import _model_sets_count
        return int(_model_sets_count(instance.model) or 0)
    return int(getattr(instance, 'expected_pieces', 0) or 0)


class AssemblyStageRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = AssemblyStageRecord
        fields = '__all__'

    def to_representation(self, instance):
        can_view_prices = viewer_can_view(self.context, 'view_assembly_prices')
        ctx = self.context if isinstance(self.context, dict) else {}
        log_counts_map = ctx.get('assembly_log_counts')
        if isinstance(log_counts_map, dict):
            days_cnt, entries_cnt = log_counts_map.get(instance.pk, (0, 0))
        elif hasattr(instance, '_logged_days_count') and hasattr(instance, '_total_logged_entries'):
            days_cnt = int(getattr(instance, '_logged_days_count') or 0)
            entries_cnt = int(getattr(instance, '_total_logged_entries') or 0)
        else:
            from django.db.models import Count as _Count
            agg = AssemblyDailyProductionEntry.objects.filter(assembly_record_id=instance.pk).aggregate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )
            days_cnt = int(agg.get('days') or 0)
            entries_cnt = int(agg.get('entries') or 0)

        prev_workshop_name = _resolve_assembly_previous_workshop_name(
            instance,
            finishings_by_model=ctx.get('routing_finishings_by_model'),
            ironings_by_model=ctx.get('routing_ironings_by_model'),
            dispatches_by_model=ctx.get('routing_sewings_by_model'),
        )
        part_label_resolved = (
            instance.piece_label
            or (dict(PART_TYPE_CHOICES).get(instance.part_type, instance.part_type) if instance.part_type else '')
        )

        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model),
            'model_code': instance.model.model_code,
            'stage': instance.stage,
            'stage_label': instance.stage_label,
            'part_type': instance.part_type or '',
            'piece_label': part_label_resolved,
            'part_label': part_label_resolved,
            'routing_group_id': instance.routing_group_id,
            'routing_piece_id': instance.routing_piece_id,
            'pieces_count': _fallback_assembly_pieces_count(instance),
            'daily_log_reminder_enabled': bool(instance.daily_log_reminder_enabled),
            'logged_days_count': int(days_cnt),
            'total_logged_entries': int(entries_cnt),
            'previous_workshop_name': prev_workshop_name,
            'vendor_name': instance.vendor_name or '',
            'workshop_id': workshop_ext_id(instance),
            'entry_date': to_date_str(instance.entry_date) or None,
            'expected_exit_date': to_date_str(instance.expected_exit_date) or None,
            'actual_exit_date': to_date_str(instance.actual_exit_date) or None,
            'status': 'مكتملة' if instance.is_completed else 'جارية الآن',
            'is_completed': instance.is_completed,
            'is_overdue': instance.is_overdue,
            'notes': instance.notes or '',
            # أسعار مراحل الأسمبلي تُخفى (None) لمن لا يملك صلاحية عرضها.
            'cost_per_piece': float(instance.cost_per_piece or 0) if can_view_prices else None,
            'total_cost': float(instance.total_cost or 0) if can_view_prices else None,
            'materials_deducted': bool(instance.materials_deducted),
            'materials_deducted_details': (
                instance.materials_deducted_details
                if isinstance(instance.materials_deducted_details, list)
                else []
            ),
            'expected_pieces': int(instance.expected_pieces or 0),
            'completed_pieces': (
                int(instance.completed_pieces)
                if instance.completed_pieces is not None
                else None
            ),
            'shortage_pieces': int(instance.shortage_pieces or 0),
            'packaging_variance_matrix': (
                instance.packaging_variance_matrix
                if isinstance(instance.packaging_variance_matrix, dict)
                else {}
            ),
            'total_packed_sets': int(instance.total_packed_sets or 0),
            'total_actual_leftover': int(instance.total_actual_leftover or 0),
            'total_variance_diff': int(instance.total_variance_diff or 0),
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class WorkshopEvaluationSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkshopEvaluation
        fields = '__all__'

    def to_representation(self, instance):
        resolved_criteria = instance.get_resolved_criteria_scores()
        criteria_defs = [
            {'key': key, 'label': label, 'score': resolved_criteria.get(key, 5)}
            for key, label in get_workshop_criteria_defs(instance.stage)
        ]
        return {
            'id': get_ext_id(instance),
            'workshop_id': workshop_ext_id(instance),
            'workshop_name': instance.workshop_name or '',
            'stage': instance.stage,
            'stage_label': WORKSHOP_EVALUATION_STAGE_LABELS.get(instance.stage, instance.stage),
            'model_id': get_ext_id(instance.model),
            'model_code': instance.model.model_code if instance.model_id else '',
            'print_dispatch_id': get_ext_id(instance.print_dispatch) if instance.print_dispatch_id else '',
            'sewing_dispatch_id': get_ext_id(instance.sewing_dispatch) if instance.sewing_dispatch_id else '',
            'finishing_record_id': get_ext_id(instance.finishing_record) if instance.finishing_record_id else '',
            'assembly_stage_record_id': get_ext_id(instance.assembly_stage_record) if getattr(instance, 'assembly_stage_record_id', None) else '',
            'delivery_timeliness': int(instance.delivery_timeliness or 5),
            'work_quality': int(instance.work_quality or 5),
            'finishing_quality': int(instance.finishing_quality or 5),
            'criteria_scores': resolved_criteria,
            'criteria_items': criteria_defs,
            'overall_score': instance.overall_score,
            'notes': instance.notes or '',
            'evaluated_by': instance.evaluated_by or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class PackagingMaterialTransactionSerializer(serializers.ModelSerializer):
    class Meta:
        model = PackagingMaterialTransaction
        fields = '__all__'

    def to_representation(self, instance):
        can_view_prices = viewer_can_view(self.context, 'view_assembly_prices')
        return {
            'id': get_ext_id(instance),
            'size_rule_id': get_ext_id(instance.size_rule),
            'operation': instance.operation,
            'operation_label': instance.get_operation_display(),
            'amount': instance.amount,
            'model_id': get_ext_id(instance.model) if instance.model_id else '',
            'model_code_ref': instance.model_code_ref or '',
            'notes': instance.notes or '',
            'timestamp': instance.timestamp or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            # سعر الوحدة وإجمالي الحركة يُخفيان (None) لمن لا يملك صلاحية الأسعار.
            'price_per_unit': float(instance.price_per_unit or 0) if can_view_prices else None,
            'total_cost': (
                round(float(instance.price_per_unit or 0) * float(instance.amount or 0), 2)
                if can_view_prices else None
            ),
        }


class PackagingMaterialSizeRuleSerializer(serializers.ModelSerializer):
    class Meta:
        model = PackagingMaterialSizeRule
        fields = '__all__'

    def to_representation(self, instance):
        supplier = instance.supplier
        can_view_prices = viewer_can_view(self.context, 'view_assembly_prices')
        return {
            'id': get_ext_id(instance),
            'rule_id': get_ext_id(instance.rule),
            'rule_key': instance.rule.material_key if instance.rule else '',
            'size_group_id': instance.size_group_id or '',
            'size_group_name': instance.size_group_name or '',
            'consumption_per_piece': instance.consumption_per_piece,
            'dimensions_spec': instance.dimensions_spec or '',
            'supplier_id': get_ext_id(supplier) if supplier else '',
            'supplier_name': supplier.name if supplier else '',
            'supplier_phone': (supplier.phone or '') if supplier else '',
            'min_alert_threshold': instance.min_alert_threshold,
            'current_stock': instance.current_stock,
            # سعر وحدة خامة التشغيل يُخفى (None) لمن لا يملك صلاحية الأسعار.
            'price_per_unit': float(instance.price_per_unit or 0) if can_view_prices else None,
            'total_stock_value': (
                round(float(instance.price_per_unit or 0) * float(instance.current_stock or 0), 2)
                if can_view_prices else None
            ),
            'transactions': PackagingMaterialTransactionSerializer(
                instance.transactions.all(), many=True, context=self.context
            ).data,
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class PackagingMaterialRuleSerializer(serializers.ModelSerializer):
    class Meta:
        model = PackagingMaterialRule
        fields = '__all__'

    def to_representation(self, instance):
        # نستخدم الكاش المحمّل مسبقاً عبر prefetch_related
        # ('size_rules__rule', 'size_rules__supplier', 'size_rules__transactions')
        # بدلاً من استعلام جديد لكل قاعدة يلغي الـ prefetch.
        size_rules = list(instance.size_rules.all())
        total_stock = sum(float(row.current_stock or 0) for row in size_rules)
        return {
            'id': get_ext_id(instance),
            'material_key': instance.material_key,
            'name': instance.label,
            'icon': instance.icon or '',
            'unit': instance.unit,
            'rule_mode': instance.rule_mode,
            'applicable_size_groups': instance.applicable_size_groups or [],
            'is_active': instance.is_active,
            'total_stock': round(total_stock, 3),
            'size_rules': PackagingMaterialSizeRuleSerializer(
                size_rules, many=True, context=self.context
            ).data,
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class InternalMessageSerializer(serializers.ModelSerializer):
    class Meta:
        model = InternalMessage
        fields = '__all__'

    def to_representation(self, instance):
        ts = instance.created_at_str or (instance.created_at.strftime('%H:%M') if instance.created_at else '')
        return {
            'id': get_ext_id(instance),
            'sender_id': get_ext_id(instance.sender),
            'sender_name': instance.sender.real_name,
            'receiver_id': get_ext_id(instance.receiver),
            'receiver_name': instance.receiver.real_name,
            'content': instance.content,
            'created_at': ts,
            'is_read': bool(instance.is_read),
        }


class AuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditLog
        fields = '__all__'

    def to_representation(self, instance):
        if instance.timestamp:
            ts = instance.timestamp
        elif instance.created_at:
            created = instance.created_at
            if timezone.is_aware(created):
                created = timezone.localtime(created)
            ts = created.strftime('%Y-%m-%d %H:%M:%S')
        else:
            ts = ''
        raw_changes = instance.changes if isinstance(instance.changes, list) else []
        section_text = instance.section or ''
        details_text = instance.details or ''

        # ------------------------------------------------------------------
        # Server-Side AuditLog Masking (قسم الحسابات — أمني حرج / Zero Client-Side Leakage)
        # إذا كان السجل تابعاً لقسم الحسابات والناظر لا يملك صلاحية الحسابات:
        # يُحجب كل رقم أو مبلغ أو اسم عميل أو رقم فاتورة قبل إرسال JSON تماماً.
        # ------------------------------------------------------------------
        from .audit_utils import (
            ACCOUNTING_AUDIT_MASKED_MESSAGE,
            ACCOUNTING_AUDIT_SECTION,
            COSTING_AUDIT_MASKED_MESSAGE,
            COSTING_AUDIT_SECTION,
            is_accounting_audit_log,
            is_costing_audit_log,
        )

        if is_accounting_audit_log(instance):
            from .permissions import user_has_accounting_access

            viewer_profile = _viewer_profile(self.context)
            if not user_has_accounting_access(viewer_profile):
                masked_changes = [
                    {
                        'field': '***',
                        'label': '***',
                        'old': '***',
                        'new': '***',
                    }
                    for ch in raw_changes
                    if isinstance(ch, dict)
                ]
                return {
                    'id': get_ext_id(instance),
                    'userId': instance.user_id_ref or '',
                    'userName': instance.user_name,
                    'userFullName': instance.user_full_name or instance.user_name,
                    'section': section_text or ACCOUNTING_AUDIT_SECTION,
                    'actionType': instance.action_type or '',
                    'action': 'عملية في قسم الحسابات',
                    'targetName': '***',
                    'details': ACCOUNTING_AUDIT_MASKED_MESSAGE,
                    'changes': masked_changes,
                    'masked': True,
                    'ip_address': instance.ip_address or '127.0.0.1',
                    'timestamp': ts,
                }

        if is_costing_audit_log(instance):
            from .permissions import can_view_model_costing_profitability

            viewer_profile = _viewer_profile(self.context)
            if not can_view_model_costing_profitability(viewer_profile):
                masked_changes = [
                    {
                        'field': '***',
                        'label': '***',
                        'old': '***',
                        'new': '***',
                    }
                    for ch in raw_changes
                    if isinstance(ch, dict)
                ]
                return {
                    'id': get_ext_id(instance),
                    'userId': instance.user_id_ref or '',
                    'userName': instance.user_name,
                    'userFullName': instance.user_full_name or instance.user_name,
                    'section': section_text or COSTING_AUDIT_SECTION,
                    'actionType': instance.action_type or '',
                    'action': 'عملية في تقرير التكلفة والربحية',
                    'targetName': '***',
                    'details': COSTING_AUDIT_MASKED_MESSAGE,
                    'changes': masked_changes,
                    'masked': True,
                    'ip_address': instance.ip_address or '127.0.0.1',
                    'timestamp': ts,
                }

        def _can_see_change(field_name: str) -> bool:
            if field_name in {'monthly_salary', 'net_pay', 'total_net_pay'}:
                return viewer_can_view(self.context, *SALARY_PERMISSION_KEYS)
            if field_name in {'amount', 'total_amount', 'value'} and any(
                k in section_text for k in ('موارد', 'رواتب', 'سلف', 'سُلف', 'مكاف')
            ):
                target_and_details = f"{instance.target_name or ''} {details_text}"
                if field_name == 'value' or 'مكاف' in target_and_details:
                    return viewer_can_view(self.context, *SALARY_PERMISSION_KEYS)
                return viewer_can_view(self.context, 'hr_loans', 'hr_payroll', 'can_manage_hr')
            if field_name == 'unit_price' and 'الإنتاج التام' in section_text:
                from .permissions import can_view_finished_goods_prices
                vp = _viewer_profile(self.context)
                return False if vp is None else can_view_finished_goods_prices(vp)
            if field_name in {
                'price', 'price_per_unit', 'unit_price', 'unit_price_snapshot', 'purchased_price',
                'cost_per_piece', 'print_cost_per_piece', 'total_cost',
            }:
                if 'قماش' in section_text or 'أقمشة' in section_text:
                    return viewer_can_view(self.context, 'view_fabric_prices')
                if 'إكسسوار' in section_text:
                    return viewer_can_view(self.context, 'view_accessory_prices')
                if 'مطابع' in section_text or 'طباع' in section_text or field_name == 'print_cost_per_piece':
                    return viewer_can_view(self.context, 'view_printing_prices', 'view_printing_costs')
                if 'مكن' in section_text or 'خياط' in section_text:
                    return viewer_can_view(self.context, 'view_sewing_prices')
                if any(k in section_text for k in ('تشطيب', 'مكوا', 'أسمبلي', 'تعبئ', 'خامات التشغيل')):
                    return viewer_can_view(self.context, 'view_assembly_prices')
                return viewer_can_view(
                    self.context,
                    'view_fabric_prices', 'view_accessory_prices',
                    'view_printing_prices', 'view_sewing_prices', 'view_assembly_prices',
                )
            return True

        changes = []
        masked_any = False
        for ch in raw_changes:
            if not isinstance(ch, dict):
                continue
            fname = str(ch.get('field') or '')
            if _can_see_change(fname):
                changes.append(ch)
            else:
                masked_any = True
                changes.append({**ch, 'old': '🔒 محجوب', 'new': '🔒 محجوب'})

        if masked_any:
            import re as _re
            details_text = _re.sub(r'[0-9]+(?:\.[0-9]+)?\s*→\s*[0-9]+(?:\.[0-9]+)?', '🔒 محجوب', details_text)
            details_text = _re.sub(r'(بسعر|بمبلغ|الصافي:?|التكلفة:?|السعر:?|الإجمالي:?)\s*[0-9,]+(?:\.[0-9]+)?(?:\s*ج\.?م\.?)?', r'\1 🔒 محجوب', details_text)
            details_text = _re.sub(r'[0-9,]+(?:\.[0-9]+)?\s*ج\.?م\.?', '🔒 محجوب', details_text)

        return {
            'id': get_ext_id(instance),
            'userId': instance.user_id_ref or '',
            'userName': instance.user_name,
            'userFullName': instance.user_full_name or instance.user_name,
            'section': section_text,
            'actionType': instance.action_type or '',
            'action': instance.action,
            'targetName': instance.target_name or '',
            'details': details_text,
            'changes': changes,
            'ip_address': instance.ip_address or '127.0.0.1',
            'timestamp': ts,
        }


# ---------------------------------------------------------------------------
# Human Resources (HR) - الموارد البشرية
# ---------------------------------------------------------------------------

class HRJobTitleSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRJobTitle
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'title': instance.title,
            'department': instance.department,
            'department_label': instance.department_label,
            'employees_count': instance.employees.count(),
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class HREmployeeSerializer(serializers.ModelSerializer):
    class Meta:
        model = HREmployee
        fields = '__all__'

    def validate_photo(self, value):
        return normalize_image_field(value, 'hr', 'صورة الموظف')

    def to_representation(self, instance):
        job = instance.job
        can_salary = viewer_can_view(self.context, *SALARY_PERMISSION_KEYS)
        missing_fields = compute_employee_missing_fields(instance, include_salary=can_salary)
        return {
            'id': get_ext_id(instance),
            'employee_code': instance.employee_code or '',
            'name': instance.name,
            'job_id': get_ext_id(job),
            'job_title': job.title if job else '',
            'department': instance.department,
            'department_label': instance.department_label,
            # المرتب يُخفى (None) لمن لا يملك صلاحية الرواتب.
            # نفحص المفاتيح الثلاثة صراحةً (مطابقة لـ canAccessHRSection('payroll'))
            # بدلاً من الاعتماد على ترقية has_perm الضمنية للصلاحية العامة.
            'monthly_salary': (
                float(instance.monthly_salary or 0)
                if can_salary
                else None
            ),
            'rule_application_mode': instance.rule_application_mode,
            'rule_application_mode_label': instance.get_rule_application_mode_display(),
            'national_id': (
                (instance.national_id or '')
                if viewer_can_view(self.context, 'hr_employees', 'hr_payroll', 'can_manage_hr', 'manage_permissions')
                else ''
            ),
            'birth_date': (
                (to_date_str(instance.birth_date) or None)
                if viewer_can_view(self.context, 'hr_employees', 'hr_payroll', 'can_manage_hr', 'manage_permissions')
                else None
            ),
            'hire_date': to_date_str(instance.hire_date) or None,
            'termination_date': to_date_str(instance.termination_date) or None,
            'shift_start_time': to_time_str(instance.shift_start_time) if instance.shift_start_time else '',
            'shift_end_time': to_time_str(instance.shift_end_time) if instance.shift_end_time else '',
            'late_grace_minutes': instance.late_grace_minutes,
            'late_grace_period_months': instance.late_grace_period_months,
            'recurring_bonus_plan_ids': [
                get_ext_id(p) for p in instance.recurring_bonus_plans.all()
            ] if instance.pk else [],
            'recurring_bonus_plans': [
                {
                    'id': get_ext_id(p),
                    'name': p.name,
                    'category': p.category,
                    'category_label': p.get_category_display(),
                    'value_type': p.value_type,
                    'value': float(p.value or 0),
                    'is_active': bool(p.is_active),
                }
                for p in instance.recurring_bonus_plans.all()
            ] if instance.pk else [],
            'phone': instance.phone or '',
            'photo': instance.photo or '',
            'notes': instance.notes or '',
            'is_active': bool(instance.is_active),
            'skip_incomplete_review': bool(getattr(instance, 'skip_incomplete_review', False)),
            'missing_fields': missing_fields,
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
            **rank_payload(instance, self.context),
        }


class HRAttendanceSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRAttendanceSettings
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': str(instance.id),
            'official_start_time': to_time_str(instance.official_start_time, '08:00'),
            'official_end_time': to_time_str(instance.official_end_time, '17:00'),
            'weekly_off_day': instance.weekly_off_day,
            'weekly_off_day_label': instance.weekly_off_day_label,
            'month_calculation_days': instance.month_calculation_days or 30,
            'weekly_off_work_multiplier': float(instance.weekly_off_work_multiplier if instance.weekly_off_work_multiplier is not None else 1.0),
            'weekly_off_partial_hour_multiplier': float(instance.weekly_off_partial_hour_multiplier if instance.weekly_off_partial_hour_multiplier is not None else 1.0),
            'overtime_regular_multiplier': float(instance.overtime_regular_multiplier if instance.overtime_regular_multiplier is not None else 1.0),
            'overtime_night_multiplier': float(instance.overtime_night_multiplier if instance.overtime_night_multiplier is not None else 1.0),
            'overtime_holiday_multiplier': float(instance.overtime_holiday_multiplier if instance.overtime_holiday_multiplier is not None else 2.0),
            'monthly_late_grace_minutes': int(instance.monthly_late_grace_minutes or 0),
            'monthly_late_grace_period_months': int(instance.monthly_late_grace_period_months or 1),
            'working_hours_per_day': float(instance.working_hours_per_day),
            'rules_json': instance.rules_json if isinstance(instance.rules_json, list) else [],
            'overtime_rules': instance.overtime_rules if isinstance(instance.overtime_rules, list) else [],
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class HRAttendanceRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRAttendanceRecord
        fields = '__all__'

    @staticmethod
    def _fmt_time(value):
        return to_time_str(value)

    def to_representation(self, instance):
        employee = instance.employee
        return {
            'id': get_ext_id(instance),
            'employee_id': get_ext_id(employee),
            'employee_code': employee.employee_code if employee else '',
            'employee_name': employee.name if employee else '',
            'department': employee.department if employee else '',
            'date': to_date_str(instance.date) or None,
            'check_in': self._fmt_time(instance.check_in),
            'check_out': self._fmt_time(instance.check_out),
            'status': instance.status,
            'status_label': instance.get_status_display(),
            'is_excused': bool(instance.is_excused),
            'absence_decision': instance.absence_decision or '',
            'absence_decision_label': instance.get_absence_decision_display(),
            'excuse_note': instance.excuse_note or '',
            'manual_deduction': bool(instance.manual_deduction),
            'calculated_deduction_days': float(instance.calculated_deduction_days or 0),
            'calculated_deduction_hours': float(instance.calculated_deduction_hours or 0),
            'late_minutes': float(instance.late_minutes or 0),
            'early_minutes': float(instance.early_minutes or 0),
            'overtime_days': float(instance.overtime_days or 0),
            'overtime_hours': float(instance.overtime_hours or 0),
            'weekly_off_worked_hours': float(instance.weekly_off_worked_hours) if instance.weekly_off_worked_hours is not None else None,
            'weekly_off_hour_multiplier_override': (
                float(instance.weekly_off_hour_multiplier_override)
                if instance.weekly_off_hour_multiplier_override is not None
                else None
            ),
            'sunday_deduction_days': float(instance.sunday_deduction_days or 0),
            'sunday_deduction_note': instance.sunday_deduction_note or '',
            'weekly_off_override': instance.weekly_off_override or 'default',
            'weekly_off_override_label': instance.get_weekly_off_override_display(),
            'review_status': instance.review_status,
            'review_status_label': instance.get_review_status_display(),
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class HRPenaltySerializer(serializers.ModelSerializer):
    class Meta:
        model = HRPenalty
        fields = '__all__'

    def to_representation(self, instance):
        employee = instance.employee
        return {
            'id': get_ext_id(instance),
            'employee_id': get_ext_id(employee),
            'employee_code': employee.employee_code if employee else '',
            'employee_name': employee.name if employee else '',
            'date': to_date_str(instance.date) or None,
            'penalty_type': instance.penalty_type,
            'penalty_type_label': instance.get_penalty_type_display(),
            'value': float(instance.value or 0),
            'reason': instance.reason or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class HRLoanSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRLoan
        fields = '__all__'

    def to_representation(self, instance):
        employee = instance.employee
        return {
            'id': get_ext_id(instance),
            'employee_id': get_ext_id(employee),
            'employee_code': employee.employee_code if employee else '',
            'employee_name': employee.name if employee else '',
            'date': to_date_str(instance.date) or None,
            'amount': float(instance.amount or 0),
            'loan_kind': instance.loan_kind or 'standard',
            'loan_kind_label': instance.get_loan_kind_display(),
            'parent_loan_id': get_ext_id(instance.parent_loan) if instance.parent_loan_id else None,
            'total_amount': float(instance.total_amount if instance.total_amount is not None else (instance.amount or 0)),
            'installments_count': int(instance.installments_count or 1),
            'installment_number': int(instance.installment_number or 1),
            'source_month': instance.source_month or '',
            'notes': instance.notes or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class HRBonusPlanSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRBonusPlan
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'name': instance.name,
            'category': instance.category,
            'category_label': instance.get_category_display(),
            'value_type': instance.value_type,
            'value_type_label': instance.get_value_type_display(),
            'value': float(instance.value or 0),
            'requires_full_month': bool(instance.requires_full_month),
            'affected_by_absence': bool(instance.affected_by_absence),
            'absence_deduction_percent': float(instance.absence_deduction_percent or 0),
            'affected_by_late': bool(instance.affected_by_late),
            'late_deduction_percent': float(instance.late_deduction_percent or 0),
            'is_active': bool(instance.is_active),
            'notes': instance.notes or '',
            'employees_count': instance.employees.count(),
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class HRDirectBonusSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRDirectBonus
        fields = '__all__'

    def to_representation(self, instance):
        employee = instance.employee
        return {
            'id': get_ext_id(instance),
            'employee_id': get_ext_id(employee),
            'employee_code': employee.employee_code if employee else '',
            'employee_name': employee.name if employee else '',
            'date': to_date_str(instance.date) or None,
            'amount': float(instance.amount or 0),
            'reason': instance.reason or '',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class HRPayrollSnapshotSerializer(serializers.ModelSerializer):
    class Meta:
        model = HRPayrollSnapshot
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'month': instance.month,
            'is_locked': bool(instance.is_locked),
            'locked_at': instance.locked_at.isoformat() if instance.locked_at else '',
            'locked_by': instance.locked_by or '',
            'settings_snapshot': instance.settings_snapshot if isinstance(instance.settings_snapshot, dict) else {},
            'rows': instance.rows_json if isinstance(instance.rows_json, list) else [],
            'totals': instance.totals_json if isinstance(instance.totals_json, dict) else {},
            'notes': instance.notes or '',
        }


def sanitize_rollback_snapshot(raw_snapshot, context) -> dict:
    """يزيل الحقول المالية (cost_per_piece / total_cost) من لقطة التراجع لغير المخوّلين."""
    if not isinstance(raw_snapshot, dict):
        return {}
    snapshot = dict(raw_snapshot)
    section_rules = (
        ('print_dispatches', ('view_printing_prices', 'view_printing_costs')),
        ('sewing_dispatches', ('view_sewing_prices',)),
        ('finishing_records', ('view_assembly_prices',)),
        ('assembly_stage_records', ('view_assembly_prices',)),
    )
    for key, perm_keys in section_rules:
        items = snapshot.get(key)
        if not isinstance(items, list):
            continue
        if viewer_can_view(context, *perm_keys):
            continue
        cleaned = []
        for item in items:
            if isinstance(item, dict):
                copy_item = dict(item)
                copy_item.pop('cost_per_piece', None)
                copy_item.pop('total_cost', None)
                copy_item.pop('price_per_unit', None)
                cleaned.append(copy_item)
            else:
                cleaned.append(item)
        snapshot[key] = cleaned
    return snapshot


class ModelStageRollbackLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = ModelStageRollbackLog
        fields = '__all__'

    def to_representation(self, instance):
        from .services_rollback import ROLLBACK_STAGE_LABELS
        sanitized_snapshot = sanitize_rollback_snapshot(
            instance.deleted_records_snapshot,
            self.context,
        )
        snap = sanitized_snapshot if isinstance(sanitized_snapshot, dict) else {}
        scope = snap.get('scope') or 'model'
        return {
            'id': get_ext_id(instance),
            'model_id': get_ext_id(instance.model_item) if instance.model_item else '',
            'model_code': instance.model_code or '',
            'scope': scope,
            'scope_type': snap.get('scope_type') or ('model' if scope == 'model' else ''),
            'routing_piece_id': snap.get('routing_piece_id'),
            'part_type': snap.get('part_type') or '',
            'piece_name': snap.get('piece_name') or '',
            'group_name': snap.get('group_name') or '',
            'target_scope_label': snap.get('target_scope_label') or (
                'الموديل بالكامل' if scope == 'model' else (snap.get('piece_name') or '')
            ),
            'from_step_index': snap.get('from_step_index'),
            'to_step_index': snap.get('to_step_index'),
            'from_step_label': snap.get('from_step_label') or '',
            'to_step_label': snap.get('to_step_label') or '',
            'from_stage': instance.from_stage or '',
            'from_stage_label': ROLLBACK_STAGE_LABELS.get(instance.from_stage, instance.from_stage),
            'to_stage': instance.to_stage or '',
            'to_stage_label': ROLLBACK_STAGE_LABELS.get(instance.to_stage, instance.to_stage),
            'reason': instance.reason or '',
            'performed_by': instance.performed_by or '',
            'deleted_records_snapshot': sanitized_snapshot,
            'created_at': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M:%S')
                if instance.created_at
                else ''
            ),
        }


# ---------------------------------------------------------------------------
# Phase 1: FactoryBrand, Dozens Packing, and Finished Goods Warehouse
# ---------------------------------------------------------------------------

def split_dozens_and_pieces(total_pieces: int):
    pieces = max(0, int(total_pieces or 0))
    return pieces // 12, pieces % 12


def compute_after_sewing_actual_pieces(model: ModelItem) -> int:
    """
    حساب العدد الفعلي السليم من العد بعد المكن (after_sewing):
    - يقرأ سجلات QCRecord(stage='after_sewing') أولاً.
    - في الموديلات متعددة القطع (مثل طقم تيشرت + بنطلون) يأخذ الحد الأدنى بين القطع
      المقاسة بعد المكن لتكوين أطقم كاملة (أو مجموعها إن وُجدت قطعة واحدة).
    - إن لم توجد سجلات QC بعد المكن، يأخذ model.count_after_sewing، ثم احتياطياً
      الأطقم السليمة / المقصوصة.
    """
    from .services import get_model_parts, normalize_part_key, model_part_summary

    qc_rows = list(
        QCRecord.objects.select_related('routing_piece').filter(model=model, stage='after_sewing')
    )
    if qc_rows:
        if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
            # لموديلات خط السير الديناميكي: نجمع السجلات على مستوى كل مجموعة أو قطعة منفردة
            # وإذا سُجل أكثر من قطعة داخل نفس المجموعة نأخذ الحد الأدنى أو المرجع دون جمع مزدوج.
            by_unit_piece = {}
            for rec in qc_rows:
                rp = getattr(rec, 'routing_piece', None) if rec.routing_piece_id else None
                if rp is not None and rp.group_id:
                    unit_key = f'group:{rp.group_id}'
                    sub_key = f'piece:{rp.pk}'
                elif rp is not None:
                    unit_key = f'piece:{rp.pk}'
                    sub_key = unit_key
                else:
                    unit_key = normalize_part_key(getattr(rec, 'part_type', '') or 'shirt')
                    sub_key = unit_key
                sub_map = by_unit_piece.setdefault(unit_key, {})
                sub_map[sub_key] = sub_map.get(sub_key, 0) + max(0, int(rec.counted_pieces or 0))
            unit_totals = []
            for sub_map in by_unit_piece.values():
                pos_vals = [v for v in sub_map.values() if v > 0]
                if pos_vals:
                    unit_totals.append(min(pos_vals))
            if unit_totals:
                return min(unit_totals)

        parts = get_model_parts(model)
        by_part = {}
        for rec in qc_rows:
            pkey = normalize_part_key(getattr(rec, 'part_type', '') or 'shirt')
            by_part[pkey] = by_part.get(pkey, 0) + max(0, int(rec.counted_pieces or 0))
        non_zero_parts = {k: v for k, v in by_part.items() if v > 0}
        if 'single' in parts or len(non_zero_parts) <= 1:
            total = sum(by_part.values())
            if total > 0:
                return total
        elif non_zero_parts:
            # طقم متعدد القطع: عدد الأطقم السليمة الكاملة بعد المكن = أقل قطعة سليمة
            matched = [non_zero_parts[p] for p in parts if p in non_zero_parts]
            if matched:
                return min(matched)
            return min(non_zero_parts.values())

    if int(getattr(model, 'count_after_sewing', 0) or 0) > 0:
        return int(model.count_after_sewing)

    summary = model_part_summary(model)
    return max(
        0,
        int(summary.get('finished_good_sets') or 0)
        or int(summary.get('completed_sets') or 0)
        or int(getattr(model, 'total_cut_pieces', 0) or 0)
        or 0,
    )


def build_after_sewing_matrix(model: ModelItem) -> dict:
    """
    يبني مصفوفة الألوان × المقاسات من سجلات العد بعد المكن (QCRecord stage='after_sewing')
    للعرض والطباعة على ورقة الدست.
    """
    from .services import get_model_parts, normalize_part_key

    size_def = resolve_by_id(SizeDef, getattr(model, 'size_category_id', None))
    ordered_sizes = []
    if size_def and size_def.values:
        ordered_sizes = [s.strip() for s in str(size_def.values).split(',') if s.strip()]

    qc_rows = list(
        QCRecord.objects.filter(model=model, stage='after_sewing').order_by('id')
    )

    parts = get_model_parts(model)
    part_labels = dict(PART_TYPE_CHOICES)
    by_part_raw = {}
    all_sizes = list(ordered_sizes)
    all_colors = []

    for rec in qc_rows:
        pkey = normalize_part_key(getattr(rec, 'part_type', '') or 'shirt')
        cname = (rec.color_name or '').strip() or 'بدون لون'
        sname = (rec.size or '').strip() or '—'
        qty = max(0, int(rec.counted_pieces or 0))
        if cname not in all_colors:
            all_colors.append(cname)
        if sname not in all_sizes:
            all_sizes.append(sname)
        part_entry = by_part_raw.setdefault(pkey, {})
        color_entry = part_entry.setdefault(cname, {})
        color_entry[sname] = color_entry.get(sname, 0) + qty

    # المصفوفة المجمعة للعرض الأساسي في الورقة
    distinct_parts = [p for p in parts if p in by_part_raw] or list(by_part_raw.keys())
    combined_cells = {}
    row_totals = {}
    col_totals = {s: 0 for s in all_sizes}
    grand_total = 0

    for cname in all_colors:
        combined_cells[cname] = {}
        row_sum = 0
        for sname in all_sizes:
            if len(distinct_parts) > 1 and 'single' not in parts:
                vals = [
                    by_part_raw.get(p, {}).get(cname, {}).get(sname, 0)
                    for p in distinct_parts
                    if cname in by_part_raw.get(p, {})
                ]
                cell_val = min(vals) if vals else 0
            else:
                cell_val = sum(
                    by_part_raw.get(p, {}).get(cname, {}).get(sname, 0)
                    for p in distinct_parts
                )
            combined_cells[cname][sname] = cell_val
            row_sum += cell_val
            col_totals[sname] = col_totals.get(sname, 0) + cell_val
        row_totals[cname] = row_sum
        grand_total += row_sum

    by_part = []
    for pkey in distinct_parts:
        p_colors = list(by_part_raw[pkey].keys())
        p_row_totals = {}
        p_col_totals = {s: 0 for s in all_sizes}
        p_grand = 0
        for cname in p_colors:
            rsum = 0
            for sname in all_sizes:
                v = by_part_raw[pkey][cname].get(sname, 0)
                rsum += v
                p_col_totals[sname] = p_col_totals.get(sname, 0) + v
            p_row_totals[cname] = rsum
            p_grand += rsum
        by_part.append({
            'part_type': pkey,
            'part_label': part_labels.get(pkey, pkey),
            'colors': p_colors,
            'sizes': all_sizes,
            'cells': by_part_raw[pkey],
            'row_totals': p_row_totals,
            'col_totals': p_col_totals,
            'grand_total': p_grand,
        })

    return {
        'size_category_name': size_def.name if size_def else '',
        'sizes': all_sizes,
        'colors': all_colors,
        'cells': combined_cells,
        'row_totals': row_totals,
        'col_totals': col_totals,
        'grand_total': grand_total,
        'by_part': by_part,
    }


def default_model_description(model: ModelItem) -> str:
    """وصف افتراضي للموديل يُسحب تلقائياً عند إنشاء سجل مخزن الإنتاج التام."""
    parts = [p for p in [(model.model_type or '').strip(), (model.design_notes or '').strip()] if p]
    if not parts:
        return model.model_code or ''
    return ' - '.join(parts)[:255]


class FactoryBrandSerializer(serializers.ModelSerializer):
    class Meta:
        model = FactoryBrand
        fields = '__all__'

    def to_representation(self, instance):
        clean_logo = clean_public_image_url(instance.logo_url)
        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'name': instance.name,
            'subtitle': (getattr(instance, 'subtitle', '') or '').strip(),
            'phone': (getattr(instance, 'phone', '') or '').strip(),
            'address': (getattr(instance, 'address', '') or '').strip(),
            'invoice_note': (getattr(instance, 'invoice_note', '') or '').strip(),
            'logo_url': clean_logo,
            'logo_thumb_url': thumb_url_for_image_url(clean_logo),
            'is_active': bool(instance.is_active),
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
        }


class DozenProductionLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = DozenProductionLog
        fields = '__all__'

    def to_representation(self, instance):
        rec_by = getattr(instance, 'recorded_by', None)
        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'run_id': get_ext_id(instance.run) if instance.run_id else '',
            'dozens_count': int(instance.dozens_count or 0),
            'extra_pieces': int(instance.extra_pieces or 0),
            'total_pieces': int(instance.total_pieces or 0),
            'recorded_by_id': get_ext_id(rec_by) if rec_by else '',
            'recorded_by_name': (rec_by.real_name or rec_by.username) if rec_by else 'النظام',
            'recorded_at': instance.recorded_at.isoformat() if instance.recorded_at else '',
            'recorded_at_display': (
                timezone.localtime(instance.recorded_at).strftime('%Y-%m-%d %H:%M')
                if instance.recorded_at
                else ''
            ),
            'notes': instance.notes or '',
        }


class DozenProductionRunSerializer(serializers.ModelSerializer):
    class Meta:
        model = DozenProductionRun
        fields = '__all__'

    def to_representation(self, instance):
        model = instance.model
        factory_obj = getattr(model, 'factory', None)
        started_by = getattr(instance, 'started_by', None)
        logs_qs = list(instance.logs.select_related('recorded_by').all())
        completed_pieces = sum(int(l.total_pieces or 0) for l in logs_qs)
        actual_pieces = int(instance.actual_pieces or 0)
        remaining_pieces = max(0, actual_pieces - completed_pieces)

        expected_dozens, expected_remainder = split_dozens_and_pieces(actual_pieces)
        completed_dozens, completed_remainder = split_dozens_and_pieces(completed_pieces)
        remaining_dozens, remaining_remainder = split_dozens_and_pieces(remaining_pieces)

        include_matrix = bool(self.context.get('include_matrix', True))
        matrix = build_after_sewing_matrix(model) if include_matrix else None
        clean_img = clean_public_image_url(model.image)

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'model_id': get_ext_id(model),
            'model_code': model.model_code,
            'model_type': model.model_type or '',
            'model_description': default_model_description(model),
            'model_image': clean_img,
            'model_image_thumb': thumb_url_for_image_url(clean_img),
            'model_status': model.status or '',
            'size_category_id': model.size_category_id or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'factory_logo_url': (factory_obj.logo_url or '') if factory_obj else '',
            'factory_subtitle': (getattr(factory_obj, 'subtitle', '') or '') if factory_obj else '',
            'factory_phone': (getattr(factory_obj, 'phone', '') or '') if factory_obj else '',
            'factory_address': (getattr(factory_obj, 'address', '') or '') if factory_obj else '',
            'factory_invoice_note': (getattr(factory_obj, 'invoice_note', '') or '') if factory_obj else '',
            'started_at': instance.started_at.isoformat() if instance.started_at else '',
            'started_at_display': (
                timezone.localtime(instance.started_at).strftime('%Y-%m-%d %H:%M')
                if instance.started_at
                else ''
            ),
            'started_by_id': get_ext_id(started_by) if started_by else '',
            'started_by_name': (started_by.real_name or started_by.username) if started_by else 'النظام',
            'actual_pieces': actual_pieces,
            'expected_dozens': expected_dozens,
            'expected_remainder_pieces': expected_remainder,
            'completed_pieces': completed_pieces,
            'completed_dozens': completed_dozens,
            'completed_remainder_pieces': completed_remainder,
            'remaining_pieces': remaining_pieces,
            'remaining_dozens': remaining_dozens,
            'remaining_remainder_pieces': remaining_remainder,
            'is_temporarily_shelved': bool(instance.is_temporarily_shelved),
            'shelved_at': instance.shelved_at.isoformat() if instance.shelved_at else None,
            'shelved_note': instance.shelved_note or '',
            'completed_at': instance.completed_at.isoformat() if instance.completed_at else None,
            'completed_at_display': (
                timezone.localtime(instance.completed_at).strftime('%Y-%m-%d %H:%M')
                if instance.completed_at
                else ''
            ),
            'logs': DozenProductionLogSerializer(logs_qs, many=True, context=self.context).data,
            'after_sewing_matrix': matrix,
        }


class FinishedGoodsStockSerializer(serializers.ModelSerializer):
    class Meta:
        model = FinishedGoodsStock
        fields = '__all__'

    def to_representation(self, instance):
        from .permissions import can_manage_finished_goods_prices, can_view_finished_goods_prices

        request = self.context.get('request') if isinstance(self.context, dict) else None
        profile = getattr(request, 'user_profile', None) if request is not None else None
        can_view_prices = False if profile is None else can_view_finished_goods_prices(profile)
        can_manage_prices = False if profile is None else can_manage_finished_goods_prices(profile)

        model = instance.model
        factory_obj = getattr(model, 'factory', None)
        available_pieces = instance.available_pieces
        available_dozens, available_remainder = split_dozens_and_pieces(available_pieces)

        unit_price_val = float(instance.unit_price or 0) if can_view_prices else None
        total_value_val = float(instance.total_value) if can_view_prices else None

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'model_id': get_ext_id(model),
            'model_code': model.model_code,
            'model_type': model.model_type or '',
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'factory_logo_url': (factory_obj.logo_url or '') if factory_obj else '',
            'description': instance.description or default_model_description(model),
            'total_received_pieces': int(instance.total_received_pieces or 0),
            'total_sold_pieces': int(instance.total_sold_pieces or 0),
            'available_pieces': available_pieces,
            'available_dozens': available_dozens,
            'available_remainder_pieces': available_remainder,
            'unit_price': unit_price_val,
            'total_value': total_value_val,
            'can_view_prices': can_view_prices,
            'can_manage_prices': can_manage_prices,
            'farsha_number': instance.farsha_number or '',
            'farsha_assigned_at': instance.farsha_assigned_at.isoformat() if instance.farsha_assigned_at else None,
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


# ---------------------------------------------------------------------------
# Phase 2: Accounting Section (Customers & Invoices)
# ---------------------------------------------------------------------------

def _q2(val) -> Decimal:
    return Decimal(str(val if val is not None else '0.00')).quantize(
        Decimal('0.01'), rounding=ROUND_HALF_UP
    )


class AccountingSeasonSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccountingSeason
        fields = '__all__'

    def to_representation(self, instance):
        created_by = getattr(instance, 'created_by', None)
        closed_by = getattr(instance, 'closed_by', None)
        stats_map = self.context.get('season_stats_map') or {}
        stats = stats_map.get(instance.pk)
        if stats is None:
            stats = self.context.get('single_season_stats') or {}

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'name': instance.name,
            'start_date': to_date_str(instance.start_date),
            'end_date': to_date_str(instance.end_date) if instance.end_date else '',
            'status': instance.status or AccountingSeason.STATUS_OPEN,
            'status_label': instance.get_status_display(),
            'is_current': bool(instance.is_current),
            'closed_at': instance.closed_at.isoformat() if instance.closed_at else None,
            'closed_at_display': (
                timezone.localtime(instance.closed_at).strftime('%Y-%m-%d %H:%M')
                if instance.closed_at
                else ''
            ),
            'closed_by_id': get_ext_id(closed_by) if closed_by else '',
            'closed_by_name': (
                (closed_by.real_name or closed_by.username) if closed_by else ''
            ),
            'notes': instance.notes or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (
                (created_by.real_name or created_by.username) if created_by else 'النظام'
            ),
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'active_customers_count': int(stats.get('active_customers_count', 0)),
            'invoices_count': int(stats.get('invoices_count', 0)),
            'returns_count': int(stats.get('returns_count', 0)),
            'payments_count': int(stats.get('payments_count', 0)),
            'adjustments_count': int(stats.get('adjustments_count', 0)),
            'total_opening_balance': float(_q2(stats.get('total_opening_balance', Decimal('0.00')))),
            'total_invoices': float(_q2(stats.get('total_invoices', Decimal('0.00')))),
            'total_returns': float(_q2(stats.get('total_returns', Decimal('0.00')))),
            'total_payments': float(_q2(stats.get('total_payments', Decimal('0.00')))),
            'total_adjustments': float(_q2(stats.get('total_adjustments', Decimal('0.00')))),
            'net_balances': float(_q2(stats.get('net_balances', Decimal('0.00')))),
        }


class CustomerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Customer
        fields = '__all__'

    def to_representation(self, instance):
        from django.db.models import Sum

        created_by = getattr(instance, 'created_by', None)
        season = self.context.get('season')

        if hasattr(instance, 'opening_balance_ann') and instance.opening_balance_ann is not None:
            opening_balance = _q2(instance.opening_balance_ann)
        elif season is not None:
            ob = CustomerSeasonOpeningBalance.objects.filter(
                season=season, customer=instance
            ).values_list('opening_balance', flat=True).first()
            opening_balance = _q2(ob or Decimal('0.00'))
        else:
            opening_balance = Decimal('0.00')

        if hasattr(instance, 'invoices_count_ann') and instance.invoices_count_ann is not None:
            invoices_count = int(instance.invoices_count_ann or 0)
        else:
            inv_qs = instance.invoices.filter(status=Invoice.STATUS_ACTIVE)
            if season is not None:
                inv_qs = inv_qs.filter(season=season)
            invoices_count = inv_qs.count()

        if hasattr(instance, 'total_sales_ann') and instance.total_sales_ann is not None:
            total_sales = _q2(instance.total_sales_ann)
        elif hasattr(instance, 'total_invoiced_amount_ann') and instance.total_invoiced_amount_ann is not None:
            total_sales = _q2(instance.total_invoiced_amount_ann)
        else:
            inv_qs = instance.invoices.filter(status=Invoice.STATUS_ACTIVE)
            if season is not None:
                inv_qs = inv_qs.filter(season=season)
            agg = inv_qs.aggregate(total=Sum('total_amount'))
            total_sales = _q2(agg.get('total') or Decimal('0.00'))

        if hasattr(instance, 'total_returns_ann') and instance.total_returns_ann is not None:
            total_returns = _q2(instance.total_returns_ann)
        else:
            ret_qs = instance.sales_returns.filter(status=SalesReturnInvoice.STATUS_ACTIVE)
            if season is not None:
                ret_qs = ret_qs.filter(season=season)
            agg_ret = ret_qs.aggregate(total=Sum('total_amount'))
            total_returns = _q2(agg_ret.get('total') or Decimal('0.00'))

        if hasattr(instance, 'total_payments_ann') and instance.total_payments_ann is not None:
            total_payments = _q2(instance.total_payments_ann)
        else:
            pay_qs = instance.payments.filter(status=CustomerPayment.STATUS_ACTIVE)
            if season is not None:
                pay_qs = pay_qs.filter(season=season)
            agg_pay = pay_qs.aggregate(total=Sum('amount'))
            total_payments = _q2(agg_pay.get('total') or Decimal('0.00'))

        if hasattr(instance, 'total_adjustments_ann') and instance.total_adjustments_ann is not None:
            total_adjustments = _q2(instance.total_adjustments_ann)
        else:
            adj_qs = instance.adjustments.filter(status=CustomerAdjustment.STATUS_ACTIVE)
            if season is not None:
                adj_qs = adj_qs.filter(season=season)
            agg_adj = adj_qs.aggregate(total=Sum('amount'))
            total_adjustments = _q2(agg_adj.get('total') or Decimal('0.00'))

        if hasattr(instance, 'current_balance_ann') and instance.current_balance_ann is not None:
            current_balance = _q2(instance.current_balance_ann)
        else:
            current_balance = _q2(
                opening_balance + total_sales - total_returns - total_payments - total_adjustments
            )

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'name': instance.name,
            'discount_percentage': float(_q2(instance.discount_percentage or Decimal('0.00'))),
            'phone': instance.phone or '',
            'address': instance.address or '',
            'is_active': bool(instance.is_active),
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'opening_balance': float(opening_balance),
            'invoices_count': invoices_count,
            'total_invoiced_amount': float(total_sales),
            'total_sales': float(total_sales),
            'total_returns': float(total_returns),
            'total_payments': float(total_payments),
            'total_adjustments': float(total_adjustments),
            'current_balance': float(current_balance),
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class InvoiceItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = InvoiceItem
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'line_number': int(instance.line_number or 0),
            'model_id': get_ext_id(instance.model_item) if instance.model_item_id else '',
            'model_code': instance.model_code or '',
            'description': instance.description or '',
            'quantity_pieces': int(instance.quantity_pieces or 0),
            'unit_price': float(instance.unit_price or Decimal('0.00')),
            'line_total': float(instance.line_total or Decimal('0.00')),
        }


class InvoiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Invoice
        fields = '__all__'

    def to_representation(self, instance):
        customer = getattr(instance, 'customer', None)
        season = getattr(instance, 'season', None)
        factory = getattr(instance, 'factory', None)
        created_by = getattr(instance, 'created_by', None)
        cancelled_by = getattr(instance, 'cancelled_by', None)
        items_qs = list(instance.items.select_related('model_item').all())

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'invoice_number': int(instance.invoice_number),
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'customer_id': get_ext_id(customer) if customer else '',
            'customer_name': customer.name if customer else '',
            'customer_phone': (customer.phone or '') if customer else '',
            'customer_address': (customer.address or '') if customer else '',
            'factory_id': get_ext_id(factory) if factory else None,
            'factory_name': factory.name if factory else '',
            'factory_logo_url': (factory.logo_url or '') if factory else '',
            'factory_subtitle': (getattr(factory, 'subtitle', '') or '') if factory else '',
            'factory_phone': (getattr(factory, 'phone', '') or '') if factory else '',
            'factory_address': (getattr(factory, 'address', '') or '') if factory else '',
            'factory_invoice_note': (getattr(factory, 'invoice_note', '') or '') if factory else '',
            'invoice_date': to_date_str(instance.invoice_date),
            'subtotal': float(instance.subtotal or Decimal('0.00')),
            'discount_percentage': float(instance.discount_percentage or Decimal('0.00')),
            'discount_amount': float(instance.discount_amount or Decimal('0.00')),
            'total_amount': float(instance.total_amount or Decimal('0.00')),
            'total_items_count': int(instance.total_items_count or 0),
            'total_pieces_count': int(instance.total_pieces_count or 0),
            'status': instance.status or Invoice.STATUS_ACTIVE,
            'status_label': instance.get_status_display(),
            'cancelled_at': instance.cancelled_at.isoformat() if instance.cancelled_at else None,
            'cancelled_at_display': (
                timezone.localtime(instance.cancelled_at).strftime('%Y-%m-%d %H:%M')
                if instance.cancelled_at
                else ''
            ),
            'cancelled_by_id': get_ext_id(cancelled_by) if cancelled_by else '',
            'cancelled_by_name': (
                (cancelled_by.real_name or cancelled_by.username) if cancelled_by else ''
            ),
            'cancel_reason': instance.cancel_reason or '',
            'notes': instance.notes or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'items': InvoiceItemSerializer(items_qs, many=True, context=self.context).data,
        }


class CustomerPaymentSerializer(serializers.ModelSerializer):
    class Meta:
        model = CustomerPayment
        fields = '__all__'

    def to_representation(self, instance):
        customer = getattr(instance, 'customer', None)
        season = getattr(instance, 'season', None)
        collection_batch = getattr(instance, 'collection_batch', None)
        created_by = getattr(instance, 'created_by', None)
        cancelled_by = getattr(instance, 'cancelled_by', None)
        try:
            cheque = instance.cheque
        except CustomerCheque.DoesNotExist:
            cheque = None

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'payment_number': int(instance.payment_number),
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'collection_batch_id': get_ext_id(collection_batch) if collection_batch else None,
            'collection_batch_number': int(collection_batch.batch_number) if collection_batch else None,
            'collection_batch_collector_name': (collection_batch.collector_name or '') if collection_batch else '',
            'customer_id': get_ext_id(customer) if customer else '',
            'customer_name': customer.name if customer else '',
            'payment_date': to_date_str(instance.payment_date),
            'amount': float(_q2(instance.amount or Decimal('0.00'))),
            'payment_method': instance.payment_method or CustomerPayment.METHOD_CASH,
            'payment_method_label': instance.get_payment_method_display(),
            'reference_number': instance.reference_number or '',
            'cheque_due_date': to_date_str(instance.cheque_due_date) if instance.cheque_due_date else '',
            'cheque_id': get_ext_id(cheque) if cheque else None,
            'cheque_number': cheque.cheque_number if cheque else '',
            'cheque_drawer_name': cheque.drawer_name if cheque else '',
            'cheque_bank_name': cheque.bank_name if cheque else '',
            'cheque_status': cheque.status if cheque else '',
            'cheque_status_label': cheque.get_status_display() if cheque else '',
            'notes': instance.notes or '',
            'status': instance.status or CustomerPayment.STATUS_ACTIVE,
            'status_label': instance.get_status_display(),
            'cancelled_at': instance.cancelled_at.isoformat() if instance.cancelled_at else None,
            'cancelled_at_display': (
                timezone.localtime(instance.cancelled_at).strftime('%Y-%m-%d %H:%M')
                if instance.cancelled_at
                else ''
            ),
            'cancelled_by_id': get_ext_id(cancelled_by) if cancelled_by else '',
            'cancelled_by_name': (
                (cancelled_by.real_name or cancelled_by.username) if cancelled_by else ''
            ),
            'cancel_reason': instance.cancel_reason or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
        }


class CustomerAdjustmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = CustomerAdjustment
        fields = '__all__'

    def to_representation(self, instance):
        customer = getattr(instance, 'customer', None)
        season = getattr(instance, 'season', None)
        created_by = getattr(instance, 'created_by', None)
        cancelled_by = getattr(instance, 'cancelled_by', None)

        prefetched = getattr(instance, '_prefetched_objects_cache', None) or {}
        if 'related_invoices' in prefetched:
            rel_invoices = list(prefetched['related_invoices'])
        else:
            rel_invoices = list(
                instance.related_invoices.all().order_by('invoice_number', 'id')
            )

        related_invoices_data = [
            {
                'id': get_ext_id(inv),
                'db_id': inv.pk,
                'invoice_number': int(inv.invoice_number),
                'invoice_date': to_date_str(inv.invoice_date),
                'subtotal': float(_q2(inv.subtotal or Decimal('0.00'))),
                'discount_percentage': float(_q2(inv.discount_percentage or Decimal('0.00'))),
                'discount_amount': float(_q2(inv.discount_amount or Decimal('0.00'))),
                'total_amount': float(_q2(inv.total_amount or Decimal('0.00'))),
                'status': inv.status or Invoice.STATUS_ACTIVE,
            }
            for inv in rel_invoices
        ]

        items_breakdown = instance.items_breakdown if isinstance(instance.items_breakdown, list) else []

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'adjustment_number': int(instance.adjustment_number),
            'season_id': get_ext_id(season) if season else None,
            'season_db_id': season.pk if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'customer_id': get_ext_id(customer) if customer else '',
            'customer_db_id': customer.pk if customer else None,
            'customer_name': customer.name if customer else '',
            'customer_phone': (customer.phone or '') if customer else '',
            'adjustment_type': instance.adjustment_type or CustomerAdjustment.TYPE_OTHER_CREDIT,
            'adjustment_type_label': instance.get_adjustment_type_display(),
            'adjustment_date': to_date_str(instance.adjustment_date),
            'amount': float(_q2(instance.amount or Decimal('0.00'))),
            'old_discount_percentage': (
                float(_q2(instance.old_discount_percentage))
                if instance.old_discount_percentage is not None
                else None
            ),
            'new_discount_percentage': (
                float(_q2(instance.new_discount_percentage))
                if instance.new_discount_percentage is not None
                else None
            ),
            'base_amount': float(_q2(instance.base_amount or Decimal('0.00'))),
            'related_invoices': related_invoices_data,
            'related_invoice_ids': [row['id'] for row in related_invoices_data],
            'related_invoice_numbers': [row['invoice_number'] for row in related_invoices_data],
            'items_breakdown': items_breakdown,
            'status': instance.status or CustomerAdjustment.STATUS_ACTIVE,
            'status_label': instance.get_status_display(),
            'cancelled_at': instance.cancelled_at.isoformat() if instance.cancelled_at else None,
            'cancelled_at_display': (
                timezone.localtime(instance.cancelled_at).strftime('%Y-%m-%d %H:%M')
                if instance.cancelled_at
                else ''
            ),
            'cancelled_by_id': get_ext_id(cancelled_by) if cancelled_by else '',
            'cancelled_by_name': (
                (cancelled_by.real_name or cancelled_by.username) if cancelled_by else ''
            ),
            'cancel_reason': instance.cancel_reason or '',
            'notes': instance.notes or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
        }


class PaymentCollectionBatchSerializer(serializers.ModelSerializer):
    class Meta:
        model = PaymentCollectionBatch
        fields = '__all__'

    def to_representation(self, instance):
        season = getattr(instance, 'season', None)
        created_by = getattr(instance, 'created_by', None)

        prefetched = getattr(instance, '_prefetched_objects_cache', None) or {}
        if 'payments' in prefetched:
            payments_list = list(prefetched['payments'])
        else:
            payments_list = list(
                instance.payments.select_related(
                    'customer', 'season', 'cheque', 'created_by', 'cancelled_by'
                ).order_by('payment_number', 'id')
            )

        method_totals = {
            CustomerPayment.METHOD_CASH: Decimal('0.00'),
            CustomerPayment.METHOD_BANK_TRANSFER: Decimal('0.00'),
            CustomerPayment.METHOD_CHEQUE: Decimal('0.00'),
            CustomerPayment.METHOD_OTHER: Decimal('0.00'),
        }
        method_counts = {
            CustomerPayment.METHOD_CASH: 0,
            CustomerPayment.METHOD_BANK_TRANSFER: 0,
            CustomerPayment.METHOD_CHEQUE: 0,
            CustomerPayment.METHOD_OTHER: 0,
        }
        active_total = Decimal('0.00')
        active_count = 0
        cancelled_count = 0

        for pay in payments_list:
            if pay.status == CustomerPayment.STATUS_ACTIVE:
                amt = _q2(pay.amount or Decimal('0.00'))
                method_key = pay.payment_method or CustomerPayment.METHOD_CASH
                if method_key not in method_totals:
                    method_key = CustomerPayment.METHOD_OTHER
                method_totals[method_key] += amt
                method_counts[method_key] += 1
                active_total += amt
                active_count += 1
            else:
                cancelled_count += 1

        cash_total = float(_q2(method_totals[CustomerPayment.METHOD_CASH]))
        bank_total = float(_q2(method_totals[CustomerPayment.METHOD_BANK_TRANSFER]))
        cheque_total = float(_q2(method_totals[CustomerPayment.METHOD_CHEQUE]))
        other_total = float(_q2(method_totals[CustomerPayment.METHOD_OTHER]))

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'batch_number': int(instance.batch_number),
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'collection_date': to_date_str(instance.collection_date),
            'collector_name': instance.collector_name or '',
            'notes': instance.notes or '',
            'total_amount': float(_q2(instance.total_amount or Decimal('0.00'))),
            'total_count': int(instance.total_count or 0),
            'active_total_amount': float(_q2(active_total)),
            'active_count': active_count,
            'cancelled_count': cancelled_count,
            'cash_total': cash_total,
            'bank_transfer_total': bank_total,
            'cheque_total': cheque_total,
            'other_total': other_total,
            'method_totals': {
                'cash': cash_total,
                'bank_transfer': bank_total,
                'cheque': cheque_total,
                'other': other_total,
            },
            'method_counts': {
                'cash': method_counts[CustomerPayment.METHOD_CASH],
                'bank_transfer': method_counts[CustomerPayment.METHOD_BANK_TRANSFER],
                'cheque': method_counts[CustomerPayment.METHOD_CHEQUE],
                'other': method_counts[CustomerPayment.METHOD_OTHER],
            },
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'payments': CustomerPaymentSerializer(
                payments_list, many=True, context=self.context
            ).data,
        }


class SalesReturnItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = SalesReturnItem
        fields = '__all__'

    def to_representation(self, instance):
        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'line_number': int(instance.line_number or 0),
            'model_id': get_ext_id(instance.model_item) if instance.model_item_id else '',
            'model_code': instance.model_code or '',
            'description': instance.description or '',
            'quantity_pieces': int(instance.quantity_pieces or 0),
            'unit_price': float(_q2(instance.unit_price or Decimal('0.00'))),
            'line_total': float(_q2(instance.line_total or Decimal('0.00'))),
        }


class SalesReturnInvoiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = SalesReturnInvoice
        fields = '__all__'

    def to_representation(self, instance):
        customer = getattr(instance, 'customer', None)
        season = getattr(instance, 'season', None)
        factory = getattr(instance, 'factory', None)
        created_by = getattr(instance, 'created_by', None)
        cancelled_by = getattr(instance, 'cancelled_by', None)
        items_qs = list(instance.items.select_related('model_item').all())

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'return_number': int(instance.return_number),
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'customer_id': get_ext_id(customer) if customer else '',
            'customer_name': customer.name if customer else '',
            'customer_phone': (customer.phone or '') if customer else '',
            'customer_address': (customer.address or '') if customer else '',
            'factory_id': get_ext_id(factory) if factory else None,
            'factory_name': factory.name if factory else '',
            'factory_logo_url': (factory.logo_url or '') if factory else '',
            'factory_subtitle': (getattr(factory, 'subtitle', '') or '') if factory else '',
            'factory_phone': (getattr(factory, 'phone', '') or '') if factory else '',
            'factory_address': (getattr(factory, 'address', '') or '') if factory else '',
            'factory_invoice_note': (getattr(factory, 'invoice_note', '') or '') if factory else '',
            'return_date': to_date_str(instance.return_date),
            'subtotal': float(_q2(instance.subtotal or Decimal('0.00'))),
            'discount_percentage': float(_q2(instance.discount_percentage or Decimal('0.00'))),
            'discount_amount': float(_q2(instance.discount_amount or Decimal('0.00'))),
            'total_amount': float(_q2(instance.total_amount or Decimal('0.00'))),
            'total_items_count': int(instance.total_items_count or 0),
            'total_pieces_count': int(instance.total_pieces_count or 0),
            'status': instance.status or SalesReturnInvoice.STATUS_ACTIVE,
            'status_label': instance.get_status_display(),
            'reason': instance.reason or '',
            'notes': instance.notes or '',
            'cancelled_at': instance.cancelled_at.isoformat() if instance.cancelled_at else None,
            'cancelled_at_display': (
                timezone.localtime(instance.cancelled_at).strftime('%Y-%m-%d %H:%M')
                if instance.cancelled_at
                else ''
            ),
            'cancelled_by_id': get_ext_id(cancelled_by) if cancelled_by else '',
            'cancelled_by_name': (
                (cancelled_by.real_name or cancelled_by.username) if cancelled_by else ''
            ),
            'cancel_reason': instance.cancel_reason or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'items': SalesReturnItemSerializer(items_qs, many=True, context=self.context).data,
        }


class CustomerChequeSerializer(serializers.ModelSerializer):
    class Meta:
        model = CustomerCheque
        fields = '__all__'

    def to_representation(self, instance):
        from datetime import date as _date

        customer = getattr(instance, 'received_from_customer', None)
        season = getattr(instance, 'season', None)
        linked_payment = getattr(instance, 'linked_payment', None)
        created_by = getattr(instance, 'created_by', None)

        alert_days = self.context.get('cheque_alert_days_before')
        if alert_days is None:
            alert_days = int(getattr(GlobalSettings.get_solo(), 'cheque_alert_days_before', 5) or 5)

        today = _date.today()
        due_date = instance.due_date
        days_until_due = (due_date - today).days if due_date else None
        is_alertable_status = instance.status in (
            CustomerCheque.STATUS_IN_PORTFOLIO,
            CustomerCheque.STATUS_DEPOSITED,
        )
        is_overdue = bool(is_alertable_status and days_until_due is not None and days_until_due < 0)
        is_due_soon = bool(
            is_alertable_status and days_until_due is not None and days_until_due <= int(alert_days)
        )

        amount_dec = _q2(instance.amount or Decimal('0.00'))
        manual_collected_dec = _q2(instance.manual_collected_amount or Decimal('0.00'))
        manual_remaining_dec = _q2(max(Decimal('0.00'), amount_dec - manual_collected_dec))

        clean_img = clean_public_image_url(instance.image_url or '')
        thumb_img = thumb_url_for_image_url(clean_img) if clean_img else ''

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'season_id': get_ext_id(season) if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'drawer_name': instance.drawer_name or '',
            'drawer_name_normalized': instance.drawer_name_normalized or '',
            'cheque_number': instance.cheque_number or '',
            'bank_name': instance.bank_name or '',
            'amount': float(amount_dec),
            'received_date': to_date_str(instance.received_date),
            'due_date': to_date_str(instance.due_date),
            'days_until_due': days_until_due,
            'is_overdue': is_overdue,
            'is_due_soon': is_due_soon,
            'image_url': clean_img,
            'image_thumb_url': thumb_img,
            'received_from_customer_id': get_ext_id(customer) if customer else '',
            'received_from_customer_name': customer.name if customer else '',
            'linked_payment_id': get_ext_id(linked_payment) if linked_payment else None,
            'linked_payment_number': int(linked_payment.payment_number) if linked_payment else None,
            'linked_payment_status': linked_payment.status if linked_payment else '',
            'status': instance.status or CustomerCheque.STATUS_IN_PORTFOLIO,
            'status_label': instance.get_status_display(),
            'endorsed_to_name': instance.endorsed_to_name or '',
            'endorsed_date': to_date_str(instance.endorsed_date) if instance.endorsed_date else '',
            'endorsed_notes': instance.endorsed_notes or '',
            'bounced_date': to_date_str(instance.bounced_date) if instance.bounced_date else '',
            'bounce_reason': instance.bounce_reason or '',
            'manual_collection_status': instance.manual_collection_status or CustomerCheque.MANUAL_STATUS_PENDING,
            'manual_collection_status_label': instance.get_manual_collection_status_display(),
            'manual_collected_amount': float(manual_collected_dec),
            'manual_remaining_amount': float(manual_remaining_dec),
            'manual_collected_date': (
                to_date_str(instance.manual_collected_date) if instance.manual_collected_date else ''
            ),
            'manual_collection_notes': instance.manual_collection_notes or '',
            'notes': instance.notes or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
            'updated_at': instance.updated_at.isoformat() if instance.updated_at else '',
        }


class BadChequeDrawerSerializer(serializers.ModelSerializer):
    class Meta:
        model = BadChequeDrawer
        fields = '__all__'

    def to_representation(self, instance):
        created_by = getattr(instance, 'created_by', None)
        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'drawer_name': instance.drawer_name or '',
            'drawer_name_normalized': instance.drawer_name_normalized or '',
            'risk_note': instance.risk_note or '',
            'is_active': bool(instance.is_active),
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
        }


class CustomerAdjustmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = CustomerAdjustment
        fields = '__all__'

    def to_representation(self, instance):
        customer = getattr(instance, 'customer', None)
        season = getattr(instance, 'season', None)
        created_by = getattr(instance, 'created_by', None)
        cancelled_by = getattr(instance, 'cancelled_by', None)

        prefetched = getattr(instance, '_prefetched_objects_cache', None) or {}
        if 'related_invoices' in prefetched:
            rel_invoices = list(prefetched['related_invoices'])
        else:
            rel_invoices = list(
                instance.related_invoices.all().order_by('invoice_number', 'id')
            )

        related_invoices_data = [
            {
                'id': get_ext_id(inv),
                'db_id': inv.pk,
                'invoice_number': int(inv.invoice_number),
                'invoice_date': to_date_str(inv.invoice_date),
                'subtotal': float(_q2(inv.subtotal or Decimal('0.00'))),
                'discount_percentage': float(_q2(inv.discount_percentage or Decimal('0.00'))),
                'discount_amount': float(_q2(inv.discount_amount or Decimal('0.00'))),
                'total_amount': float(_q2(inv.total_amount or Decimal('0.00'))),
                'status': inv.status or Invoice.STATUS_ACTIVE,
            }
            for inv in rel_invoices
        ]

        items_breakdown = instance.items_breakdown if isinstance(instance.items_breakdown, list) else []

        return {
            'id': get_ext_id(instance),
            'db_id': instance.pk,
            'adjustment_number': int(instance.adjustment_number),
            'season_id': get_ext_id(season) if season else None,
            'season_db_id': season.pk if season else None,
            'season_name': season.name if season else '',
            'season_status': season.status if season else '',
            'customer_id': get_ext_id(customer) if customer else '',
            'customer_db_id': customer.pk if customer else None,
            'customer_name': customer.name if customer else '',
            'customer_phone': (customer.phone or '') if customer else '',
            'adjustment_type': instance.adjustment_type or CustomerAdjustment.TYPE_OTHER_CREDIT,
            'adjustment_type_label': instance.get_adjustment_type_display(),
            'adjustment_date': to_date_str(instance.adjustment_date),
            'amount': float(_q2(instance.amount or Decimal('0.00'))),
            'old_discount_percentage': (
                float(_q2(instance.old_discount_percentage))
                if instance.old_discount_percentage is not None
                else None
            ),
            'new_discount_percentage': (
                float(_q2(instance.new_discount_percentage))
                if instance.new_discount_percentage is not None
                else None
            ),
            'base_amount': float(_q2(instance.base_amount or Decimal('0.00'))),
            'related_invoices': related_invoices_data,
            'related_invoice_ids': [row['id'] for row in related_invoices_data],
            'related_invoice_numbers': [row['invoice_number'] for row in related_invoices_data],
            'items_breakdown': items_breakdown,
            'status': instance.status or CustomerAdjustment.STATUS_ACTIVE,
            'status_label': instance.get_status_display(),
            'cancelled_at': instance.cancelled_at.isoformat() if instance.cancelled_at else None,
            'cancelled_at_display': (
                timezone.localtime(instance.cancelled_at).strftime('%Y-%m-%d %H:%M')
                if instance.cancelled_at
                else ''
            ),
            'cancelled_by_id': get_ext_id(cancelled_by) if cancelled_by else '',
            'cancelled_by_name': (
                (cancelled_by.real_name or cancelled_by.username) if cancelled_by else ''
            ),
            'cancel_reason': instance.cancel_reason or '',
            'notes': instance.notes or '',
            'created_by_id': get_ext_id(created_by) if created_by else '',
            'created_by_name': (created_by.real_name or created_by.username) if created_by else 'النظام',
            'created_at': instance.created_at.isoformat() if instance.created_at else '',
            'created_at_display': (
                timezone.localtime(instance.created_at).strftime('%Y-%m-%d %H:%M')
                if instance.created_at
                else ''
            ),
        }
