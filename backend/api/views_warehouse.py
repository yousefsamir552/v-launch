from decimal import Decimal, ROUND_HALF_UP
from rest_framework.views import APIView
from .views_common import *
from .views_common import _truthy_permission_keys, _accessory_price_snapshot, _safe_actor_user
from .cache_version import bump_cache_version
from .models import (
    AccessoryCycleCountItem,
    AccessoryCycleCountSession,
    CuttingFabricDisposition,
    FabricCycleCountItem,
    FabricCycleCountSession,
)
from .permissions import CanPerformAccessoryCycleCount, CanPerformFabricCycleCount
from .serializers import (
    AccessoryCycleCountSessionSerializer,
    FabricCycleCountSessionSerializer,
)
from .services_anomaly import record_material_anomaly, suppress_anomaly_recording
from .services_fabric_ledger import fmt_dec, to_dec

logger = logging.getLogger(__name__)

class SizeDefViewSet(BasePermViewSet):
    queryset = SizeDef.objects.all()
    serializer_class = SizeDefSerializer
    permission_classes = [CanManageCatalog]
    required_manage_perm = 'manage_sizes'

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم مجموعة المقاسات مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        obj = SizeDef.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            values=(data.get('values') or '').strip(),
        )
        return Response(SizeDefSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data
        if 'name' in data and data['name']:
            obj.name = str(data['name']).strip()
        if 'values' in data and data['values'] is not None:
            obj.values = str(data['values']).strip()
        obj.save()
        return Response(SizeDefSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        id_candidates = [str(obj.pk)]
        if obj.client_id:
            id_candidates.append(str(obj.client_id))

        linked = []
        if ModelItem.objects.filter(is_deleted=False, size_category_id__in=id_candidates).exists():
            linked.append('موديلات نشطة')
        if PackagingMaterialSizeRule.objects.filter(size_group_id__in=id_candidates).exists():
            linked.append('قواعد خامات التعبئة والتغليف')

        if linked:
            return Response(
                {
                    'detail': (
                        f"لا يمكن حذف فئة المقاسات «{obj.name}» لأنها مرتبطة بسجلات قائمة في: "
                        + '، '.join(linked)
                        + '.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        size_name = obj.name
        obj.delete()
        set_audit_meta(
            request,
            section='الإعدادات',
            action_type='delete',
            target_name=size_name,
            details=f"حذف فئة المقاسات: {size_name}",
            include_sudo=True,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class SupplierViewSet(BasePermViewSet):
    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [CanManageCatalog]
    required_manage_perm = 'manage_suppliers'

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم المورد مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        obj = Supplier.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            phone=(data.get('phone') or '').strip(),
            whatsapp_group_link=(data.get('whatsapp_group_link') or '').strip(),
        )
        return Response(SupplierSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data
        if 'name' in data and data['name']:
            obj.name = str(data['name']).strip()
        if 'phone' in data:
            obj.phone = str(data['phone'] or '').strip()
        if 'whatsapp_group_link' in data:
            obj.whatsapp_group_link = str(data['whatsapp_group_link'] or '').strip()
        obj.save()
        return Response(SupplierSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        id_candidates = [str(obj.pk)]
        if obj.client_id:
            id_candidates.append(str(obj.client_id))

        linked = []
        if Fabric.objects.filter(is_deleted=False, supplier_id_ref__in=id_candidates).exists():
            linked.append('مخزن الأقمشة')
        if Accessory.objects.filter(supplier_id_ref__in=id_candidates).exists():
            linked.append('مخزن الإكسسوارات')
        if FabricTransaction.objects.filter(supplier=obj).exists():
            linked.append('حركات مخزن القماش')
        if AccessoryTransaction.objects.filter(supplier=obj).exists():
            linked.append('حركات مخزن الإكسسوارات')
        if PackagingMaterialSizeRule.objects.filter(supplier=obj).exists():
            linked.append('خامات التعبئة والتغليف')
        if PurchaseRequest.objects.filter(supplier=obj).exists():
            linked.append('طلبات الشراء')

        if linked:
            return Response(
                {
                    'detail': (
                        f"لا يمكن حذف المورد «{obj.name}» لوجود سجلات مرتبطة به في: "
                        + '، '.join(linked)
                        + '.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        supplier_name = obj.name
        obj.delete()
        set_audit_meta(
            request,
            section='الموردين',
            action_type='delete',
            target_name=supplier_name,
            details=f"حذف المورد: {supplier_name}",
            include_sudo=True,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


def normalize_workshop_types(value):
    """يقبل قائمة أو نصاً مفرداً ويرجع قائمة مفاتيح تخصصات صحيحة فقط."""
    if value is None:
        return []
    raw = value if isinstance(value, (list, tuple)) else [value]
    cleaned = []
    for item in raw:
        key = str(item or '').strip()
        if key in WORKSHOP_TYPE_KEYS and key not in cleaned:
            cleaned.append(key)
    return cleaned


class WorkshopViewSet(BasePermViewSet):
    queryset = Workshop.objects.all()
    serializer_class = WorkshopSerializer
    permission_classes = [CanManageCatalog]
    required_manage_perm = 'manage_suppliers'

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم الورشة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        obj = Workshop.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            phone=(data.get('phone') or '').strip(),
            whatsapp_group_link=(data.get('whatsapp_group_link') or '').strip(),
            workshop_type=normalize_workshop_types(data.get('workshop_type')),
            notes=(data.get('notes') or '').strip(),
        )
        return Response(WorkshopSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data
        if 'name' in data and data['name']:
            obj.name = str(data['name']).strip()
        if 'phone' in data:
            obj.phone = str(data['phone'] or '').strip()
        if 'whatsapp_group_link' in data:
            obj.whatsapp_group_link = str(data['whatsapp_group_link'] or '').strip()
        if 'workshop_type' in data:
            obj.workshop_type = normalize_workshop_types(data['workshop_type'])
        if 'notes' in data:
            obj.notes = str(data['notes'] or '').strip()
        obj.save()
        return Response(WorkshopSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        w_name = (obj.name or '').strip()

        def _ws_q(text_field: str):
            q = Q(workshop=obj)
            if w_name:
                q |= Q(**{f'{text_field}__iexact': w_name, 'model__is_deleted': False})
            return q

        linked = []
        if PrintDispatch.objects.filter(_ws_q('print_house')).exists():
            linked.append('إرساليات المطابع')
        if SewingDispatch.objects.filter(_ws_q('workshop_name')).exists():
            linked.append('إرساليات ورش المكن')
        if FinishingRecord.objects.filter(_ws_q('vendor_name')).exists():
            linked.append('سجلات التشطيب')
        if AssemblyStageRecord.objects.filter(_ws_q('vendor_name')).exists():
            linked.append('سجلات الأسمبلي (مكواة / تعبئة / دَست)')
        if WorkshopEvaluation.objects.filter(_ws_q('workshop_name')).exists():
            linked.append('تقييمات الورش')

        if linked:
            return Response(
                {
                    'detail': (
                        f"لا يمكن حذف الورشة «{obj.name}» لوجود سجلات تشغيل مرتبطة بها في: "
                        + '، '.join(linked)
                        + '.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        ws_name = obj.name
        obj.delete()
        set_audit_meta(
            request,
            section='الورش',
            action_type='delete',
            target_name=ws_name,
            details=f"حذف الورشة / المطبعة: {ws_name}",
            include_sudo=True,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


from .models_warehouse import FABRIC_INTENDED_PART_KEYS, FABRIC_INTENDED_PART_LABELS


def _normalize_intended_part(raw_val, *, strict: bool = False) -> str:
    clean = str(raw_val or '').strip().lower()
    if not clean:
        return 'all'
    if clean in FABRIC_INTENDED_PART_KEYS:
        return clean
    if strict:
        raise ValueError(
            f"قيمة الاستخدام الغالب للخامة غير صالحة ({raw_val}). القيم المسموحة: {', '.join(FABRIC_INTENDED_PART_KEYS)}"
        )
    return 'all'


def _resolve_supplier_ref_and_label(raw_val):
    """يرجع (supplier_ref_str, supplier_name_str) بعد تطبيع معرف المورد إن وُجد."""
    clean = str(raw_val or '').strip()
    if not clean:
        return '', ''
    sup_obj = resolve_by_id(Supplier, clean)
    if sup_obj is not None:
        return get_ext_id(sup_obj), sup_obj.name
    return clean, clean


class FabricViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'fabric'
    queryset = Fabric.objects.filter(is_deleted=False)
    serializer_class = FabricSerializer

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم الخامة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        raw_intended = data.get('intended_part') if 'intended_part' in data else data.get('intendedPart')
        try:
            intended_part = _normalize_intended_part(raw_intended, strict=raw_intended not in (None, ''))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        raw_sup = data.get('supplier_id') if 'supplier_id' in data else data.get('supplierId')
        sup_ref, _ = _resolve_supplier_ref_and_label(raw_sup)
        fab = Fabric.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            description=data.get('description') or '',
            unit=data.get('unit') or 'كيلو',
            supplier_id_ref=sup_ref,
            intended_part=intended_part,
            image=clean_image_value(data.get('image') or '', 'fabrics', 'صورة الخامة'),
        )
        return Response(FabricSerializer(fab, context={'request': request}).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        fab = self.get_object()
        data = request.data
        changes = []

        if 'name' in data:
            new_name = str(data.get('name') or '').strip()
            if not new_name:
                return Response({'detail': 'اسم الخامة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
            if new_name != fab.name:
                changes.append({'field': 'name', 'label': 'اسم الخامة', 'old': fab.name, 'new': new_name})
                fab.name = new_name

        if 'description' in data:
            new_desc = str(data.get('description') or '')
            if new_desc != (fab.description or ''):
                changes.append({'field': 'description', 'label': 'الوصف', 'old': fab.description or '—', 'new': new_desc or '—'})
                fab.description = new_desc

        if 'unit' in data and str(data.get('unit') or '').strip():
            new_unit = str(data.get('unit')).strip()
            if new_unit != fab.unit:
                changes.append({'field': 'unit', 'label': 'الوحدة', 'old': fab.unit, 'new': new_unit})
                fab.unit = new_unit

        if 'intended_part' in data or 'intendedPart' in data:
            raw_intended = data.get('intended_part') if 'intended_part' in data else data.get('intendedPart')
            try:
                new_intended = _normalize_intended_part(raw_intended, strict=raw_intended not in (None, ''))
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            old_intended = fab.intended_part or 'all'
            if new_intended != old_intended:
                changes.append({
                    'field': 'intended_part',
                    'label': 'الاستخدام الغالب للخامة',
                    'old': FABRIC_INTENDED_PART_LABELS.get(old_intended, old_intended),
                    'new': FABRIC_INTENDED_PART_LABELS.get(new_intended, new_intended),
                })
                fab.intended_part = new_intended

        if 'supplier_id' in data or 'supplierId' in data or 'supplier_id_ref' in data:
            raw_sup = (
                data.get('supplier_id')
                if 'supplier_id' in data
                else (data.get('supplierId') if 'supplierId' in data else data.get('supplier_id_ref'))
            )
            new_sup_ref, new_sup_label = _resolve_supplier_ref_and_label(raw_sup)
            old_sup_ref, old_sup_label = _resolve_supplier_ref_and_label(fab.supplier_id_ref)
            if new_sup_ref != old_sup_ref:
                changes.append({
                    'field': 'supplier_id_ref',
                    'label': 'المورد الافتراضي للخامة',
                    'old': old_sup_label or 'بدون مورد',
                    'new': new_sup_label or 'بدون مورد',
                })
                fab.supplier_id_ref = new_sup_ref

        if 'image' in data:
            fab.image = clean_image_value(data.get('image') or '', 'fabrics', 'صورة الخامة')

        fab.save()
        if changes:
            set_audit_meta(
                request,
                section='مخزن القماش',
                action_type='update',
                target_name=fab.name,
                details=f"تحديث بيانات خامة القماش: {fab.name}",
                changes=changes,
            )
        return Response(FabricSerializer(fab, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        fab = self.get_object()
        has_reserved = fab.colors.filter(reserved_quantity__gt=0).exists()
        has_active_reqs = ModelRequirement.objects.filter(
            color__fabric=fab, model__is_deleted=False
        ).exists()
        if has_reserved or has_active_reqs:
            return Response(
                {'detail': 'لا يمكن حذف هذه الخامة لوجود كميات محجوزة أو مرتبطة بموديلات نشطة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        has_history = (
            FabricTransaction.objects.filter(Q(fabric=fab) | Q(color__fabric=fab)).exists()
            or ModelRequirement.objects.filter(color__fabric=fab).exists()
            or CuttingFabricDisposition.objects.filter(fabric_color__fabric=fab).exists()
            or FabricCycleCountItem.objects.filter(fabric_color__fabric=fab).exists()
        )
        fab_name = fab.name
        if has_history:
            fab.is_deleted = True
            fab.save(update_fields=['is_deleted'])
        else:
            fab.delete()
        set_audit_meta(
            request,
            section='مخزن القماش',
            action_type='delete',
            target_name=fab_name,
            details=f"حذف خامة القماش: {fab_name}" + (' (أرشفة للحفاظ على سجل الحركات)' if has_history else ''),
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def add_fabric_or_color(self, request):
        data = request.data
        fabric_id = data.get('fabricId') or data.get('fabric_id')
        new_fabric_name = (data.get('newFabricName') or '').strip()
        fab = resolve_by_id(Fabric, fabric_id) if fabric_id else None

        if not fab and new_fabric_name:
            raw_intended = data.get('intended_part') if 'intended_part' in data else data.get('intendedPart')
            try:
                intended_part = _normalize_intended_part(raw_intended, strict=raw_intended not in (None, ''))
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            fab_sup_ref, _ = _resolve_supplier_ref_and_label(data.get('supplierId') or data.get('supplier_id'))
            fab = Fabric.objects.create(
                client_id=data.get('newFabricClientId'),
                name=new_fabric_name,
                description='',
                unit=data.get('unit') or 'كيلو',
                supplier_id_ref=fab_sup_ref,
                intended_part=intended_part,
            )

        if not fab:
            return Response({'detail': 'يجب اختيار خامة أو كتابة اسم خامة جديدة'}, status=status.HTTP_400_BAD_REQUEST)

        clean_code = (data.get('colorCode') or data.get('color_code') or '').strip().upper()
        try:
            qty_raw = parse_finite_float(data.get('quantity'), 'الكمية', default=0.0, minimum=0.0)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        qty_dec = to_dec(qty_raw, Decimal('0'), places=3)
        qty = float(qty_dec)
        profile = getattr(request, 'user_profile', None)
        can_edit_price = is_sudo_account(profile) or (
            profile is not None and (
                profile.has_perm('edit_fabric_prices') or profile.has_perm('manage_permissions')
            )
        )
        price_per_unit = 0.0
        if can_edit_price and data.get('pricePerUnit') not in (None, ''):
            try:
                price_per_unit = parse_finite_float(data.get('pricePerUnit'), 'سعر الوحدة', default=0.0, minimum=0.0)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        with transaction.atomic():
            existing_color = (
                FabricColor.objects.select_for_update(of=('self',))
                .filter(fabric=fab, color_code__iexact=clean_code)
                .first()
            )
            was_existing = existing_color is not None
            old_qty_dec = to_dec(existing_color.quantity, Decimal('0'), places=3) if existing_color else Decimal('0.000')
            old_qty = float(old_qty_dec)
            if existing_color:
                existing_color.quantity = float(to_dec(old_qty_dec + qty_dec, Decimal('0'), places=3))
                if can_edit_price and data.get('pricePerUnit') not in (None, ''):
                    existing_color.price_per_unit = price_per_unit
                existing_color.save()
                color_obj = existing_color
                txn_notes = 'إضافة رصيد وارد للون موجود بالمخزن'
            else:
                incoming_sup_ref, _ = _resolve_supplier_ref_and_label(
                    data.get('supplierId') if 'supplierId' in data else data.get('supplier_id')
                )
                parent_sup_ref = (fab.supplier_id_ref or '').strip()
                color_sup_ref = incoming_sup_ref if (incoming_sup_ref and incoming_sup_ref != parent_sup_ref) else ''
                color_obj = FabricColor.objects.create(
                    client_id=data.get('colorClientId'),
                    fabric=fab,
                    color_code=clean_code,
                    color_name=data.get('colorName') or '',
                    hex_code=data.get('hexCode') or '#64748b',
                    supplier_id_ref=color_sup_ref,
                    price_per_unit=price_per_unit,
                    quantity=float(max(Decimal('0'), qty_dec)),
                    reserved_quantity=0.0,
                )
                txn_notes = 'رصيد افتتاحي عند إضافة اللون للمخزن'

            if qty_dec > Decimal('0'):
                FabricTransaction.objects.create(
                    color=color_obj,
                    fabric=fab,
                    model_code_ref='',
                    notes=txn_notes,
                    operation='add',
                    amount=float(qty_dec),
                    timestamp=now_str,
                    unit_price_snapshot=color_obj.price_per_unit or 0,
                    supplier=resolve_supplier_link(
                        data,
                        getattr(fab, 'supplier_id_ref', None),
                        getattr(fab, 'supplier', None),
                    ),
                )

        color_label = f"{fab.name} - {color_obj.color_code}" + (f" ({color_obj.color_name})" if color_obj.color_name else "")
        audit_changes = [
            {
                'field': 'quantity',
                'label': f'الرصيد ({fab.unit})',
                'old': f'{old_qty:g}',
                'new': f'{float(color_obj.quantity or 0):g}',
            }
        ]
        if can_edit_price and data.get('pricePerUnit') not in (None, ''):
            audit_changes.append({
                'field': 'price_per_unit',
                'label': 'سعر الوحدة',
                'old': '—',
                'new': f'{price_per_unit:g}',
            })
        set_audit_meta(
            request,
            action_type='transaction' if was_existing else 'create',
            target_name=color_label,
            details=(
                f"أضاف رصيد وارد (+{qty:g} {fab.unit}) للون موجود: {color_label}"
                if was_existing
                else f"أضاف قماش/لون جديد: {color_label} (رصيد افتتاحي {qty:g} {fab.unit})"
            ),
            changes=audit_changes,
        )

        return Response({
            'fabric': FabricSerializer(fab, context={'request': request}).data,
            'color': FabricColorSerializer(color_obj, context={'request': request}).data,
        })


class FabricColorViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'fabric'
    queryset = FabricColor.objects.select_related('fabric').all()
    serializer_class = FabricColorSerializer

    def update(self, request, *args, **kwargs):
        target = self.get_object()
        data = request.data
        profile = getattr(request, 'user_profile', None)
        can_edit_price = is_sudo_account(profile) or (
            profile is not None and (
                profile.has_perm('edit_fabric_prices') or profile.has_perm('manage_permissions')
            )
        )
        if 'price_per_unit' in data and not can_edit_price:
            raise PermissionDenied('ليس لديك صلاحية تعديل أسعار الخامات')
        # Lock the row so two concurrent stock adjustments cannot overwrite each other.
        with transaction.atomic():
            col = FabricColor.objects.select_for_update(of=('self',)).select_related('fabric').get(pk=target.pk)
            old_qty_dec = to_dec(col.quantity, Decimal('0'), places=3)
            old_qty = float(old_qty_dec)
            audit_changes = []
            if 'price_per_unit' in data and can_edit_price and data['price_per_unit'] not in (None, ''):
                try:
                    new_price = parse_finite_float(data['price_per_unit'], 'سعر الوحدة', default=0.0, minimum=0.0)
                except ValueError as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
                if new_price != float(col.price_per_unit or 0):
                    audit_changes.append({
                        'field': 'price_per_unit',
                        'label': 'سعر الوحدة',
                        'old': f'{float(col.price_per_unit or 0):g}',
                        'new': f'{new_price:g}',
                    })
                col.price_per_unit = new_price
            if 'quantity' in data:
                try:
                    new_qty_raw = parse_finite_float(data['quantity'], 'الكمية', default=0.0, minimum=0.0)
                except ValueError as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
                new_qty_dec = to_dec(new_qty_raw, Decimal('0'), places=3)
                live_reserved_dec = to_dec(
                    ModelRequirement.objects.filter(
                        color=col,
                        model__is_deleted=False,
                        model__status__in=('مرحلة التصميم', 'تصميم'),
                    ).aggregate(total=models.Sum('planned_quantity'))['total'] or 0,
                    Decimal('0'),
                    places=3,
                )
                reserved_dec = max(to_dec(col.reserved_quantity, Decimal('0'), places=3), live_reserved_dec)
                if new_qty_dec < reserved_dec:
                    return Response(
                        {'detail': f'لا يمكن تعديل الرصيد الفعلي ({fmt_dec(new_qty_dec)}) لأقل من الكمية المحجوزة ({fmt_dec(reserved_dec)}) لموديلات في مرحلة التصميم'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if float(new_qty_dec) != old_qty:
                    audit_changes.append({
                        'field': 'quantity',
                        'label': 'الكمية الفعلية',
                        'old': f'{old_qty:g}',
                        'new': f'{float(new_qty_dec):g}',
                    })
                col.quantity = float(new_qty_dec)
            if 'color_code' in data and str(data['color_code']).strip():
                new_code = str(data['color_code']).strip()
                if new_code != col.color_code:
                    audit_changes.append({
                        'field': 'color_code',
                        'label': 'كود اللون',
                        'old': col.color_code,
                        'new': new_code,
                    })
                col.color_code = new_code
            if 'color_name' in data:
                new_cname = str(data['color_name'] or '')
                if new_cname != (col.color_name or ''):
                    audit_changes.append({
                        'field': 'color_name',
                        'label': 'اسم اللون',
                        'old': col.color_name or '—',
                        'new': new_cname or '—',
                    })
                col.color_name = new_cname
            if 'hex_code' in data:
                new_hex = str(data['hex_code'] or '#64748b')
                if new_hex != (col.hex_code or ''):
                    audit_changes.append({
                        'field': 'hex_code',
                        'label': 'درجة اللون',
                        'old': col.hex_code or '—',
                        'new': new_hex,
                    })
                col.hex_code = new_hex
            if 'supplier_id' in data or 'supplierId' in data or 'supplier_id_ref' in data:
                raw_sup = (
                    data.get('supplier_id')
                    if 'supplier_id' in data
                    else (data.get('supplierId') if 'supplierId' in data else data.get('supplier_id_ref'))
                )
                new_sup_ref, new_sup_label = _resolve_supplier_ref_and_label(raw_sup)
                old_eff_ref = (col.supplier_id_ref or '').strip() or (getattr(col.fabric, 'supplier_id_ref', '') or '').strip()
                _, old_eff_label = _resolve_supplier_ref_and_label(old_eff_ref)
                if (col.supplier_id_ref or '').strip() != new_sup_ref:
                    parent_ref = (getattr(col.fabric, 'supplier_id_ref', '') or '').strip()
                    _, parent_label = _resolve_supplier_ref_and_label(parent_ref)
                    effective_new_label = new_sup_label or (f'{parent_label} (افتراضي الخامة)' if parent_label else 'بدون مورد')
                    audit_changes.append({
                        'field': 'supplier_id_ref',
                        'label': 'مورد اللون',
                        'old': old_eff_label or 'بدون مورد',
                        'new': effective_new_label,
                    })
                    col.supplier_id_ref = new_sup_ref
            col.save()
            if audit_changes:
                fab_name_lbl = getattr(col.fabric, 'name', '') or ''
                color_target = f"{fab_name_lbl} - {col.color_code}" if fab_name_lbl else col.color_code
                set_audit_meta(
                    request,
                    section='مخزن القماش',
                    action_type='update',
                    target_name=color_target,
                    details=f"تحديث بيانات لون القماش: {color_target}",
                    changes=audit_changes,
                )
            updated_qty_dec = to_dec(col.quantity, Decimal('0'), places=3)
            diff_dec = to_dec(updated_qty_dec - old_qty_dec, Decimal('0'), places=3)
            anomaly_payload = None
            if 'quantity' in data and abs(diff_dec) > Decimal('0'):
                FabricTransaction.objects.create(
                    color=col,
                    fabric=col.fabric,
                    model_code_ref='',
                    notes='تعديل رصيد مباشر من مخزن القماش',
                    operation='add' if diff_dec > Decimal('0') else 'deduct',
                    amount=float(abs(diff_dec)),
                    timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
                    unit_price_snapshot=col.price_per_unit or 0,
                    supplier=resolve_supplier_link(
                        data,
                        getattr(col, 'supplier_id_ref', None) or getattr(col.fabric, 'supplier_id_ref', None),
                        getattr(col.fabric, 'supplier', None),
                    ),
                )
                fab_name = getattr(col.fabric, 'name', '') or ''
                unit_lbl = getattr(col.fabric, 'unit', 'كيلو') or 'كيلو'
                anomaly_payload = {
                    'anomaly_type': 'manual_stock_adjustment',
                    'severity': 'critical' if abs(diff_dec) >= Decimal('20') else 'high',
                    'material_type': 'fabric',
                    'material_id_snapshot': str(col.pk),
                    'material_name_snapshot': f"{fab_name} - {col.color_code}" + (f" ({col.color_name})" if col.color_name else ''),
                    'before_payload': {
                        'target_kind': 'fabric_color',
                        'action': 'update',
                        'color_id': col.pk,
                        'fabric_id': col.fabric_id,
                        'fabric_name': fab_name,
                        'color_code': col.color_code,
                        'color_name': col.color_name,
                        'unit': unit_lbl,
                        'warehouse_stock': old_qty,
                    },
                    'after_payload': {
                        'target_kind': 'fabric_color',
                        'action': 'update',
                        'color_id': col.pk,
                        'fabric_id': col.fabric_id,
                        'fabric_name': fab_name,
                        'color_code': col.color_code,
                        'color_name': col.color_name,
                        'unit': unit_lbl,
                        'warehouse_stock': float(updated_qty_dec),
                    },
                    'stock_delta': diff_dec,
                }
            response_data = FabricColorSerializer(col, context={'request': request}).data
        if anomaly_payload:
            record_material_anomaly(actor_profile=profile, **anomaly_payload)
        return Response(response_data)

    def destroy(self, request, *args, **kwargs):
        col = self.get_object()
        if float(col.reserved_quantity or 0) > 0:
            return Response(
                {'detail': 'لا يمكن حذف هذا اللون لوجود كمية محجوزة لموديلات قيد التصميم.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if (
            FabricTransaction.objects.filter(color=col).exists()
            or ModelRequirement.objects.filter(color=col).exists()
            or CuttingFabricDisposition.objects.filter(fabric_color=col).exists()
            or FabricCycleCountItem.objects.filter(fabric_color=col).exists()
        ):
            return Response(
                {'detail': 'لا يمكن حذف هذا اللون لوجود سجل حركات مخزنية أو جرد أو موديلات مرتبطة به.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        label = f"{col.fabric.name} - {col.color_code}" if col.fabric_id else col.color_code
        col.delete()
        set_audit_meta(
            request,
            section='مخزن القماش',
            action_type='delete',
            target_name=label,
            details=f"حذف لون القماش: {label}",
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def record_transaction(self, request):
        data = request.data
        color_id = data.get('colorId') or data.get('color_id')
        target = resolve_by_id(FabricColor, color_id)
        if not target:
            return Response({'detail': 'اللون غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        op = str(data.get('operation') or '').strip()
        if op not in ('add', 'deduct'):
            return Response({'detail': 'نوع العملية غير صالح؛ المسموح add أو deduct فقط'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            amount_raw = parse_finite_float(data.get('amount'), 'الكمية', default=0.0, minimum=0.0, allow_zero=False)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        amount_dec = to_dec(amount_raw, Decimal('0'), places=3)
        if amount_dec <= Decimal('0'):
            return Response({'detail': 'الكمية يجب أن تكون أكبر من صفر (بدقة 0.001)'}, status=status.HTTP_400_BAD_REQUEST)
        amount = float(amount_dec)

        txn_client_id = data.get('id') or data.get('client_id') or data.get('request_id')
        model_code_ref = str(data.get('modelCodeRef') or data.get('model_code_ref') or '').strip()
        linked_model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if linked_model is None and model_code_ref:
            linked_model = ModelItem.objects.filter(model_code__iexact=model_code_ref, is_deleted=False).first()

        # Lock the row: two concurrent deductions must never spend the same stock twice
        # nor eat into stock reserved for models in Design.
        with transaction.atomic():
            col = FabricColor.objects.select_for_update(of=('self',)).select_related('fabric').get(pk=target.pk)
            if txn_client_id:
                existing_tr = FabricTransaction.objects.filter(client_id=str(txn_client_id)).first()
                if existing_tr:
                    return Response({
                        'color': FabricColorSerializer(col, context={'request': request}).data,
                        'transaction': FabricTransactionSerializer(existing_tr, context={'request': request}).data,
                    })
            old_qty_dec = to_dec(col.quantity, Decimal('0'), places=3)
            old_qty = float(old_qty_dec)
            if op == 'deduct':
                live_reserved_dec = to_dec(
                    ModelRequirement.objects.filter(
                        color=col,
                        model__is_deleted=False,
                        model__status__in=('مرحلة التصميم', 'تصميم'),
                    ).aggregate(total=models.Sum('planned_quantity'))['total'] or 0,
                    Decimal('0'),
                    places=3,
                )
                reserved_dec = max(to_dec(col.reserved_quantity, Decimal('0'), places=3), live_reserved_dec)
                available_dec = max(Decimal('0.000'), to_dec(old_qty_dec - reserved_dec, Decimal('0'), places=3))
                if old_qty_dec < amount_dec:
                    return Response({'detail': 'الكمية الموجودة بالمخزن لا تكفي للصرف'}, status=status.HTTP_400_BAD_REQUEST)
                if amount_dec > available_dec:
                    return Response(
                        {'detail': f'الكمية المتاحة للصرف ({fmt_dec(available_dec)}) لا تكفي؛ يوجد ({fmt_dec(reserved_dec)}) محجوزة لموديلات في مرحلة التصميم'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            if op == 'add':
                new_qty_dec = to_dec(old_qty_dec + amount_dec, Decimal('0'), places=3)
            else:
                new_qty_dec = max(Decimal('0.000'), to_dec(old_qty_dec - amount_dec, Decimal('0'), places=3))
            col.quantity = float(new_qty_dec)
            col.save()
            new_qty = float(new_qty_dec)

            tr = FabricTransaction.objects.create(
                client_id=txn_client_id,
                color=col,
                fabric=col.fabric,
                model=linked_model,
                model_code_ref=model_code_ref,
                notes=data.get('notes') or '',
                operation=op,
                amount=amount,
                timestamp=data.get('timestamp') or timezone.now().strftime('%Y-%m-%d %H:%M'),
                # سعر الوحدة التاريخي وقت الحركة + ربط المورد تلقائياً من الخامة عند عدم تمريره.
                unit_price_snapshot=col.price_per_unit or 0,
                supplier=resolve_supplier_link(
                    data,
                    getattr(col.fabric, 'supplier_id_ref', None),
                    getattr(col.fabric, 'supplier', None),
                ),
            )
            payload = {
                'color': FabricColorSerializer(col, context={'request': request}).data,
                'transaction': FabricTransactionSerializer(tr, context={'request': request}).data,
            }
        unit_label = getattr(col.fabric, 'unit', 'كيلو') or 'كيلو'
        fabric_name = getattr(col.fabric, 'name', '') or ''
        color_label = f"{fabric_name} - {col.color_code}" + (f" ({col.color_name})" if col.color_name else "")
        op_verb = 'وارد (إضافة رصيد)' if op == 'add' else 'منصرف (خصم رصيد)'
        sign = '+' if op == 'add' else '-'
        note_suffix = f" | {tr.notes}" if tr.notes else ''
        set_audit_meta(
            request,
            action_type='transaction',
            target_name=color_label,
            details=f"{op_verb} {sign}{amount:g} {unit_label} على {color_label}{note_suffix}",
            changes=[
                {'field': 'operation', 'label': 'نوع الحركة', 'old': '—', 'new': op_verb},
                {'field': 'amount', 'label': f'الكمية ({unit_label})', 'old': '—', 'new': f'{sign}{amount:g}'},
                {'field': 'quantity', 'label': f'الرصيد ({unit_label})', 'old': f'{old_qty:g}', 'new': f'{new_qty:g}'},
            ],
        )
        if op != 'add':
            if linked_model is None:
                record_material_anomaly(
                    anomaly_type='manual_stock_adjustment',
                    severity='critical' if amount >= 20 else 'high',
                    material_type='fabric',
                    material_id_snapshot=str(col.pk),
                    material_name_snapshot=color_label,
                    before_payload={
                        'target_kind': 'fabric_color',
                        'action': 'deduct',
                        'color_id': col.pk,
                        'fabric_id': col.fabric_id,
                        'fabric_name': fabric_name,
                        'color_code': col.color_code,
                        'color_name': col.color_name,
                        'unit': unit_label,
                        'warehouse_stock': old_qty,
                        'notes': tr.notes or '',
                    },
                    after_payload={
                        'target_kind': 'fabric_color',
                        'action': 'deduct',
                        'color_id': col.pk,
                        'fabric_id': col.fabric_id,
                        'fabric_name': fabric_name,
                        'color_code': col.color_code,
                        'color_name': col.color_name,
                        'unit': unit_label,
                        'warehouse_stock': new_qty,
                        'notes': tr.notes or '',
                    },
                    stock_delta=Decimal(str(new_qty)) - Decimal(str(old_qty)),
                    actor_profile=getattr(request, 'user_profile', None),
                )
            try:
                gs = GlobalSettings.objects.first()
                fab_threshold = float(getattr(gs, 'fabric_alert_threshold', 20) or 20)
                if fab_threshold > 0 and new_qty <= fab_threshold:
                    from .views_chat import emit_chat_bot_alert
                    emit_chat_bot_alert(
                        'low_stock',
                        f"⚠️ تنبيه نقص قماش: رصيد ({color_label}) انخفض إلى {new_qty:g} {unit_label} (حد الأمان: {fab_threshold:g} {unit_label}).",
                        model_item=linked_model,
                    )
            except Exception:
                pass
        return Response(payload)


class CanReadFabricLedger(permissions.BasePermission):
    """قراءة سجل حركات القماش الكامل (بدون اقتطاع 300 صف) لمخزن القماش والتقارير وحركة الموديلات."""
    def has_permission(self, request, view):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if profile is None:
            return False
        request.user_profile = profile
        if is_sudo_profile(profile):
            return True
        if request.method not in permissions.SAFE_METHODS:
            return False
        return any(
            profile.has_perm(k)
            for k in (
                'fabric_warehouse_view', 'fabric_warehouse_edit',
                'reports_view', 'reports_edit', 'can_reports',
                'models_tracking_view', 'models_tracking_edit',
            )
        )


class FabricTransactionViewSet(BaseReadOnlyPermViewSet):
    permission_classes = [CanReadFabricLedger]
    queryset = FabricTransaction.objects.select_related('color', 'fabric').all()
    serializer_class = FabricTransactionSerializer


class AccessoryTypeViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'accessories'
    queryset = AccessoryType.objects.all()
    serializer_class = AccessoryTypeSerializer

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        existing = AccessoryType.objects.filter(name__iexact=name).first()
        if existing:
            return Response(AccessoryTypeSerializer(existing).data)
        obj = AccessoryType.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            icon=data.get('icon') or 'Sparkles',
            description=data.get('description') or '',
        )
        return Response(AccessoryTypeSerializer(obj).data, status=status.HTTP_201_CREATED)


class AccessoryViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'accessories'
    queryset = Accessory.objects.all()
    serializer_class = AccessorySerializer

    def create(self, request, *args, **kwargs):
        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم صنف الإكسسوار مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        usage_type = data.get('usage_type') or 'stock'
        raw_qty = to_decimal(data.get('quantity', data.get('current_stock', 0)), Decimal('0'))
        if raw_qty < 0:
            return Response({'detail': 'الكمية لا يمكن أن تكون سالبة'}, status=status.HTTP_400_BAD_REQUEST)
        qty = raw_qty
        min_thresh = max(Decimal('0'), to_decimal(data.get('min_threshold', 10), Decimal('10')))
        target_qty = max(Decimal('0'), to_decimal(data.get('target_quantity', min_thresh), min_thresh))
        delivered_qty = max(Decimal('0'), to_decimal(data.get('delivered_quantity', qty), qty))
        # "الرصيد السابق / المرحّل" بضاعة قديمة تُصفّى فقط:
        # لا حد تنبيه، ولا شروط custom_model (الكمية المستهدفة/الموردة بلا معنى).
        if usage_type == 'carryover':
            min_thresh = Decimal('0')
            target_qty = Decimal('0')
            delivered_qty = Decimal('0')
        profile = getattr(request, 'user_profile', None)
        can_edit_price = is_sudo_account(profile) or (
            profile is not None and (
                profile.has_perm('edit_accessory_prices') or profile.has_perm('manage_permissions')
            )
        )
        price = 0.0
        if can_edit_price and data.get('price_per_unit') not in (None, ''):
            try:
                price = parse_finite_float(data.get('price_per_unit'), 'سعر الوحدة', default=0.0, minimum=0.0)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            acc = Accessory.objects.create(
                client_id=data.get('id') or data.get('client_id'),
                type_id_ref=data.get('type_id') or 'type-1',
                type_name=data.get('type_name') or 'عام',
                code=(data.get('code') or '').strip().upper(),
                name=name,
                image=clean_image_value(data.get('image') or '', 'accessories', 'صورة الصنف'),
                unit=data.get('unit') or 'قطعة',
                current_stock=qty,
                reserved_quantity=0.0,
                price_per_unit=price,
                supplier_id_ref=data.get('supplier_id') or '',
                min_threshold=min_thresh,
                usage_type=usage_type,
                custom_model_code='' if usage_type == 'carryover' else (data.get('custom_model_code') or ''),
                target_quantity=target_qty,
                delivered_quantity=delivered_qty,
                withdrawn_for_model=False if usage_type == 'carryover' else bool(data.get('withdrawn_for_model', False)),
                is_general_consumable=parse_bool_flag(data.get('is_general_consumable'), default=False),
                notes=data.get('notes') or '',
                created_at_str=data.get('created_at') or date.today().isoformat(),
            )
            if qty > 0:
                AccessoryTransaction.objects.create(
                    accessory=acc,
                    accessory_code=acc.code,
                    accessory_name=acc.name,
                    operation='add',
                    amount=qty,
                    model_code_ref=acc.custom_model_code or '',
                    notes='رصيد افتتاحي عند إضافة الصنف للمخزن',
                    timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
                    unit_price_snapshot=acc.price_per_unit or 0,
                    supplier=resolve_supplier_link(
                        data,
                        getattr(acc, 'supplier_id_ref', None),
                        getattr(acc, 'supplier', None),
                    ),
                )
        return Response(
            AccessorySerializer(acc, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        target = self.get_object()
        data = request.data
        profile = getattr(request, 'user_profile', None)
        can_edit_price = is_sudo_account(profile) or (
            profile is not None and (
                profile.has_perm('edit_accessory_prices') or profile.has_perm('manage_permissions')
            )
        )
        if 'price_per_unit' in data and not can_edit_price:
            raise PermissionDenied('ليس لديك صلاحية تعديل أسعار الإكسسوارات')
        # ارفع الصورة (إن وُجدت) قبل فتح المعاملة حتى لا نمسك قفل الصف أثناء الشبكة.
        new_image = None
        if 'image' in data:
            new_image = clean_image_value(data.get('image') or '', 'accessories', 'صورة الصنف')
        # Lock the row so concurrent stock adjustments are serialised.
        with transaction.atomic():
            acc = Accessory.objects.select_for_update().get(pk=target.pk)
            old_stock = to_decimal(acc.current_stock, Decimal('0'))
            for field in ['name', 'code', 'unit', 'usage_type', 'custom_model_code', 'type_name']:
                if field in data:
                    setattr(acc, field, data[field])
            if new_image is not None:
                acc.image = new_image
            if 'type_id' in data:
                acc.type_id_ref = data['type_id']
            if 'supplier_id' in data:
                acc.supplier_id_ref = data['supplier_id']
            stock_updated = False
            new_stk = None
            if 'quantity' in data:
                new_stk = to_decimal(data['quantity'], Decimal('0'))
                if new_stk < 0:
                    return Response({'detail': 'الكمية لا يمكن أن تكون سالبة'}, status=status.HTTP_400_BAD_REQUEST)
                stock_updated = True
            elif 'current_stock' in data:
                new_stk = to_decimal(data['current_stock'], Decimal('0'))
                if new_stk < 0:
                    return Response({'detail': 'الكمية لا يمكن أن تكون سالبة'}, status=status.HTTP_400_BAD_REQUEST)
                stock_updated = True
            if stock_updated and new_stk is not None:
                acc_refs = [str(acc.pk)]
                if acc.client_id:
                    acc_refs.append(str(acc.client_id))
                live_reserved_float = float(
                    ModelAccessory.objects.filter(
                        model__is_deleted=False,
                        is_issued=False,
                        accessory_id_ref__in=acc_refs,
                    ).aggregate(total=models.Sum('planned_quantity'))['total'] or 0
                )
                reserved_dec = max(
                    to_decimal(acc.reserved_quantity, Decimal('0')),
                    to_decimal(live_reserved_float, Decimal('0')),
                )
                if new_stk + Decimal('0.000001') < reserved_dec:
                    return Response(
                        {'detail': f'لا يمكن تعديل الرصيد الفعلي ({float(new_stk):g}) لأقل من الكمية المحجوزة ({float(reserved_dec):g}) لموديلات لم تُصرف بعد'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                acc.current_stock = new_stk
            if 'price_per_unit' in data and can_edit_price and data['price_per_unit'] not in (None, ''):
                try:
                    acc.price_per_unit = parse_finite_float(data['price_per_unit'], 'سعر الوحدة', default=0.0, minimum=0.0)
                except ValueError as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            if 'min_threshold' in data:
                acc.min_threshold = max(Decimal('0'), to_decimal(data['min_threshold'], Decimal('0')))
            if 'target_quantity' in data:
                acc.target_quantity = max(Decimal('0'), to_decimal(data['target_quantity'], Decimal('0')))
            if 'delivered_quantity' in data:
                acc.delivered_quantity = max(Decimal('0'), to_decimal(data['delivered_quantity'], Decimal('0')))
            if 'withdrawn_for_model' in data:
                acc.withdrawn_for_model = bool(data['withdrawn_for_model'])
            if 'is_general_consumable' in data:
                acc.is_general_consumable = parse_bool_flag(data['is_general_consumable'], default=False)
            if 'notes' in data:
                acc.notes = data['notes'] or ''
            # تطبيع "الرصيد السابق / المرحّل": لا حد تنبيه ولا بيانات موديل مخصص.
            if acc.usage_type == 'carryover':
                acc.min_threshold = Decimal('0')
                acc.custom_model_code = ''
                acc.target_quantity = Decimal('0')
                acc.delivered_quantity = Decimal('0')
                acc.withdrawn_for_model = False
            acc.save()
            diff = acc.current_stock - old_stock
            anomaly_payload = None
            if stock_updated and diff != 0:
                AccessoryTransaction.objects.create(
                    accessory=acc,
                    accessory_code=acc.code,
                    accessory_name=acc.name,
                    operation='add' if diff > 0 else 'deduct',
                    amount=abs(diff),
                    model_code_ref=acc.custom_model_code or '',
                    notes='تعديل رصيد مباشر من مخزن الإكسسوارات',
                    timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
                    unit_price_snapshot=acc.price_per_unit or 0,
                    supplier=resolve_supplier_link(
                        data,
                        getattr(acc, 'supplier_id_ref', None),
                        getattr(acc, 'supplier', None),
                    ),
                )
                acc_lbl = f"{acc.name} ({acc.code})" if acc.code else acc.name
                anomaly_payload = {
                    'anomaly_type': 'manual_stock_adjustment',
                    'severity': 'critical' if abs(diff) >= 100 else 'high',
                    'material_type': 'accessory',
                    'material_id_snapshot': str(acc.pk),
                    'material_name_snapshot': acc_lbl,
                    'before_payload': {
                        'target_kind': 'accessory',
                        'action': 'update',
                        'accessory_id': acc.pk,
                        'accessory_code': acc.code or '',
                        'accessory_name': acc.name or '',
                        'unit': acc.unit or 'قطعة',
                        'warehouse_stock': float(old_stock),
                    },
                    'after_payload': {
                        'target_kind': 'accessory',
                        'action': 'update',
                        'accessory_id': acc.pk,
                        'accessory_code': acc.code or '',
                        'accessory_name': acc.name or '',
                        'unit': acc.unit or 'قطعة',
                        'warehouse_stock': float(acc.current_stock),
                    },
                    'stock_delta': diff,
                }
            response_data = AccessorySerializer(acc, context={'request': request}).data
        if anomaly_payload:
            record_material_anomaly(actor_profile=profile, **anomaly_payload)
        return Response(response_data)

    def destroy(self, request, *args, **kwargs):
        acc = self.get_object()
        acc_refs = [str(acc.pk)]
        if acc.client_id:
            acc_refs.append(str(acc.client_id))
        has_active_model_acc = ModelAccessory.objects.filter(
            model__is_deleted=False,
            accessory_id_ref__in=acc_refs,
        ).exists()
        if float(acc.reserved_quantity or 0) > 0 or has_active_model_acc:
            return Response(
                {'detail': 'لا يمكن حذف هذا الإكسسوار لوجود كميات محجوزة أو مرتبطة بموديلات نشطة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if (
            AccessoryTransaction.objects.filter(accessory=acc).exists()
            or AccessoryCycleCountItem.objects.filter(accessory=acc).exists()
        ):
            return Response(
                {'detail': 'لا يمكن حذف هذا الإكسسوار لوجود سجل حركات مخزنية أو جرد مرتبط به.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        label = f"{acc.name} ({acc.code})" if acc.code else acc.name
        acc.delete()
        set_audit_meta(
            request,
            section='مخزن الإكسسوارات',
            action_type='delete',
            target_name=label,
            details=f"حذف صنف الإكسسوار: {label}",
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def record_transaction(self, request):
        data = request.data
        acc_id = data.get('accessoryId') or data.get('accessory_id')
        acc = resolve_by_id(Accessory, acc_id)
        if not acc:
            return Response({'detail': 'الصنف غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        op = str(data.get('operation') or '').strip()
        if op not in ('add', 'deduct'):
            return Response({'detail': 'نوع العملية غير صالح؛ المسموح add أو deduct فقط'}, status=status.HTTP_400_BAD_REQUEST)
        amount_dec = to_decimal(data.get('amount'), Decimal('0'))
        amount = float(amount_dec)
        if amount_dec <= 0:
            return Response({'detail': 'الكمية يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)

        txn_client_id = data.get('id') or data.get('client_id') or data.get('request_id')
        model_code_ref = str(data.get('modelCodeRef') or data.get('model_code_ref') or '').strip()
        linked_model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if linked_model is None and model_code_ref:
            linked_model = ModelItem.objects.filter(model_code__iexact=model_code_ref, is_deleted=False).first()

        # Lock the row: concurrent deductions must not oversell stock nor eat reserved stock.
        with transaction.atomic():
            acc = Accessory.objects.select_for_update().get(pk=acc.pk)
            if txn_client_id:
                existing_tr = AccessoryTransaction.objects.filter(client_id=str(txn_client_id)).first()
                if existing_tr:
                    return Response({
                        'accessory': AccessorySerializer(acc, context={'request': request}).data,
                        'transaction': AccessoryTransactionSerializer(existing_tr, context={'request': request}).data,
                    })
            current_dec = to_decimal(acc.current_stock, Decimal('0'))
            old_stock_num = float(current_dec)
            if op == 'deduct':
                acc_refs = [str(acc.pk)]
                if acc.client_id:
                    acc_refs.append(str(acc.client_id))
                live_reserved_float = float(
                    ModelAccessory.objects.filter(
                        model__is_deleted=False,
                        is_issued=False,
                        accessory_id_ref__in=acc_refs,
                    ).aggregate(total=models.Sum('planned_quantity'))['total'] or 0
                )
                reserved_dec = max(
                    to_decimal(acc.reserved_quantity, Decimal('0')),
                    to_decimal(live_reserved_float, Decimal('0')),
                )
                available_dec = max(Decimal('0'), current_dec - reserved_dec)
                if current_dec < amount_dec:
                    return Response({'detail': 'الرصيد المتاح لا يكفي للصرف'}, status=status.HTTP_400_BAD_REQUEST)
                if amount_dec > available_dec + Decimal('0.000001'):
                    return Response(
                        {'detail': f'الكمية المتاحة للصرف ({float(available_dec):g}) لا تكفي؛ يوجد ({float(reserved_dec):g}) محجوزة لموديلات لم تُصرف بعد'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            if op == 'add':
                acc.current_stock = current_dec + amount_dec
                if acc.usage_type == 'custom_model':
                    acc.delivered_quantity = to_decimal(acc.delivered_quantity, Decimal('0')) + amount_dec
            else:
                acc.current_stock = max(Decimal('0'), current_dec - amount_dec)
            acc.save()
            new_stock_num = float(acc.current_stock)

            tr = AccessoryTransaction.objects.create(
                client_id=txn_client_id,
                accessory=acc,
                accessory_code=acc.code,
                accessory_name=acc.name,
                operation=op,
                amount=amount_dec,
                model=linked_model,
                model_code_ref=model_code_ref,
                notes=data.get('notes') or '',
                timestamp=data.get('timestamp') or timezone.now().strftime('%Y-%m-%d %H:%M'),
                # سعر الوحدة التاريخي وقت الحركة + ربط المورد تلقائياً من الإكسسوار عند عدم تمريره.
                unit_price_snapshot=getattr(acc, 'price_per_unit', 0) or 0,
                supplier=resolve_supplier_link(
                    data,
                    getattr(acc, 'supplier_id_ref', None),
                    getattr(acc, 'supplier', None),
                ),
            )
            payload = {
                'accessory': AccessorySerializer(acc, context={'request': request}).data,
                'transaction': AccessoryTransactionSerializer(tr, context={'request': request}).data,
            }
        acc_label = f"{acc.name} ({acc.code})" if acc.code else acc.name
        unit_label = acc.unit or 'قطعة'
        op_verb = 'وارد (إضافة رصيد)' if op == 'add' else 'منصرف (خصم رصيد)'
        sign = '+' if op == 'add' else '-'
        note_suffix = f" | {tr.notes}" if tr.notes else ''
        set_audit_meta(
            request,
            action_type='transaction',
            target_name=acc_label,
            details=f"{op_verb} {sign}{amount:g} {unit_label} على الإكسسوار {acc_label}{note_suffix}",
            changes=[
                {'field': 'operation', 'label': 'نوع الحركة', 'old': '—', 'new': op_verb},
                {'field': 'amount', 'label': f'الكمية ({unit_label})', 'old': '—', 'new': f'{sign}{amount:g}'},
                {'field': 'current_stock', 'label': f'الرصيد ({unit_label})', 'old': f'{old_stock_num:g}', 'new': f'{new_stock_num:g}'},
            ],
        )
        if op != 'add' and linked_model is None and not getattr(acc, 'is_general_consumable', False):
            record_material_anomaly(
                anomaly_type='manual_stock_adjustment',
                severity='critical' if amount_dec >= 100 else 'high',
                material_type='accessory',
                material_id_snapshot=str(acc.pk),
                material_name_snapshot=acc_label,
                before_payload={
                    'target_kind': 'accessory',
                    'action': 'deduct',
                    'accessory_id': acc.pk,
                    'accessory_code': acc.code or '',
                    'accessory_name': acc.name or '',
                    'unit': unit_label,
                    'warehouse_stock': old_stock_num,
                    'notes': tr.notes or '',
                },
                after_payload={
                    'target_kind': 'accessory',
                    'action': 'deduct',
                    'accessory_id': acc.pk,
                    'accessory_code': acc.code or '',
                    'accessory_name': acc.name or '',
                    'unit': unit_label,
                    'warehouse_stock': new_stock_num,
                    'notes': tr.notes or '',
                },
                stock_delta=Decimal(str(new_stock_num)) - Decimal(str(old_stock_num)),
                actor_profile=getattr(request, 'user_profile', None),
            )
        if op != 'add' and acc.deficit_quantity > 0:
            try:
                from .views_chat import emit_chat_bot_alert
                emit_chat_bot_alert(
                    'low_stock',
                    f"⚠️ تنبيه نقص إكسسوار: رصيد ({acc_label}) أصبح {new_stock_num:g} {unit_label} (حد الأمان: {float(acc.min_threshold or 0):g} {unit_label} — عجز: {acc.deficit_quantity:g}).",
                    model_item=linked_model,
                )
            except Exception:
                pass
        return Response(payload)

    @action(detail=False, methods=['get'])
    def alerts(self, request):
        result = get_accessory_deficits()
        return Response(result)

    @action(detail=True, methods=['post'])
    def mark_withdrawn(self, request, pk=None):
        accessory = self.get_object()
        accessory.withdrawn_for_model = True
        accessory.save()
        return Response(AccessorySerializer(accessory, context={'request': request}).data)


class CanReadAccessoryLedger(permissions.BasePermission):
    """قراءة سجل حركات الإكسسوارات الكامل لمخزن الإكسسوارات والتقارير وحركة الموديلات."""
    def has_permission(self, request, view):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if profile is None:
            return False
        request.user_profile = profile
        if is_sudo_profile(profile):
            return True
        if request.method not in permissions.SAFE_METHODS:
            return False
        return any(
            profile.has_perm(k)
            for k in (
                'accessories_warehouse_view', 'accessories_warehouse_edit',
                'reports_view', 'reports_edit', 'can_reports',
                'models_tracking_view', 'models_tracking_edit',
            )
        )


class AccessoryTransactionViewSet(BaseReadOnlyPermViewSet):
    permission_classes = [CanReadAccessoryLedger]
    queryset = AccessoryTransaction.objects.select_related('accessory').all()
    serializer_class = AccessoryTransactionSerializer


class PurchaseRequestViewSet(BasePermViewSet):
    """
    إدارة طلبات الشراء المستقلة (Procurement / Purchase Requests):
    - CRUD كامل مع صلاحية purchase_requests_view / purchase_requests_edit.
    - إجراء mark_purchased لتوثيق السعر والمورد وتاريخ الشراء ونقل الطلب إلى السجل السابق.
    - تسجيل تلقائي مفصّل في AuditLog باللغة العربية.
    """
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'purchase_requests'
    queryset = PurchaseRequest.objects.select_related('model', 'supplier').all()
    serializer_class = PurchaseRequestSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        params = self.request.query_params
        status_filter = (params.get('status') or '').strip()
        if status_filter in ('pending', 'purchased'):
            qs = qs.filter(status=status_filter)
        category_filter = (params.get('category') or '').strip()
        if category_filter:
            qs = qs.filter(category=category_filter)
        search = (params.get('search') or params.get('q') or '').strip()
        if search:
            qs = qs.filter(
                Q(item_name__icontains=search)
                | Q(model_code_text__icontains=search)
                | Q(model__model_code__icontains=search)
                | Q(supplier_name__icontains=search)
                | Q(supplier__name__icontains=search)
                | Q(notes__icontains=search)
                | Q(category__icontains=search)
            )
        return qs

    def _resolve_category(self, raw_value):
        val = str(raw_value or '').strip()
        if not val:
            return 'إكسسوارات'
        if val in PURCHASE_REQUEST_CATEGORY_KEYS:
            return val
        return 'أخرى'

    def create(self, request, *args, **kwargs):
        data = request.data
        item_name = str(data.get('item_name') or '').strip()
        if not item_name:
            return Response({'detail': 'اسم الصنف مطلوب'}, status=status.HTTP_400_BAD_REQUEST)

        qty = to_decimal(data.get('quantity'), Decimal('0'), places=3)
        if qty <= 0:
            return Response({'detail': 'الكمية يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)

        unit = str(data.get('unit') or 'قطعة').strip() or 'قطعة'
        raw_image = str(data.get('image') or '').strip()
        image_url = (
            clean_image_value(raw_image, 'purchase_requests', 'صورة طلب الشراء')
            if raw_image
            else ''
        )

        model_ref = data.get('model_id') or data.get('model')
        model_obj = resolve_by_id(ModelItem, model_ref) if model_ref else None
        model_code_text = str(data.get('model_code_text') or '').strip()
        if model_obj and not model_code_text:
            model_code_text = model_obj.model_code or ''

        category = self._resolve_category(data.get('category'))
        notes = str(data.get('notes') or '').strip()
        profile = getattr(request, 'user_profile', None)
        created_by = ''
        if profile is not None:
            created_by = (profile.real_name or profile.username or '').strip()

        obj = PurchaseRequest.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            item_name=item_name,
            image=image_url,
            quantity=qty,
            unit=unit,
            model=model_obj,
            model_code_text=model_code_text,
            category=category,
            notes=notes,
            status='pending',
            created_by=created_by,
        )
        self._audit_created_instance = obj
        model_label = obj.model.model_code if obj.model_id else obj.model_code_text
        set_audit_meta(
            request,
            section='طلبات الشراء',
            action_type='create',
            target_name=obj.item_name,
            details=(
                f"سجّل طلب شراء جديد: {obj.item_name} ({float(obj.quantity):g} {obj.unit})"
                + (f" للموديل {model_label}" if model_label else '')
            ),
            changes=[
                {'field': 'item_name', 'label': 'اسم الصنف', 'old': '—', 'new': obj.item_name},
                {'field': 'quantity', 'label': 'الكمية', 'old': '—', 'new': f'{float(obj.quantity):g} {obj.unit}'},
                {'field': 'category', 'label': 'التصنيف', 'old': '—', 'new': obj.category},
                *(
                    [{'field': 'model_code_text', 'label': 'الموديل', 'old': '—', 'new': model_label}]
                    if model_label
                    else []
                ),
            ],
        )
        return Response(
            PurchaseRequestSerializer(obj, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data

        if 'item_name' in data:
            item_name = str(data.get('item_name') or '').strip()
            if not item_name:
                return Response({'detail': 'اسم الصنف مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
            obj.item_name = item_name

        if 'quantity' in data:
            qty = to_decimal(data.get('quantity'), Decimal('0'), places=3)
            if qty <= 0:
                return Response({'detail': 'الكمية يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)
            obj.quantity = qty

        if 'unit' in data:
            obj.unit = str(data.get('unit') or 'قطعة').strip() or 'قطعة'

        if 'image' in data:
            raw_image = str(data.get('image') or '').strip()
            obj.image = (
                clean_image_value(raw_image, 'purchase_requests', 'صورة طلب الشراء')
                if raw_image
                else ''
            )

        if 'model_id' in data or 'model' in data:
            model_ref = data.get('model_id') if 'model_id' in data else data.get('model')
            obj.model = resolve_by_id(ModelItem, model_ref) if model_ref else None

        if 'model_code_text' in data:
            obj.model_code_text = str(data.get('model_code_text') or '').strip()
        elif obj.model_id and not obj.model_code_text:
            obj.model_code_text = obj.model.model_code or ''

        if 'category' in data:
            obj.category = self._resolve_category(data.get('category'))

        if 'notes' in data:
            obj.notes = str(data.get('notes') or '').strip()

        if obj.status == 'purchased':
            if 'purchased_price' in data and data.get('purchased_price') not in (None, ''):
                price = to_decimal(data.get('purchased_price'), Decimal('-1'), places=2)
                if price < 0:
                    return Response({'detail': 'سعر الشراء يجب أن يكون رقماً صحيحاً غير سالب'}, status=status.HTTP_400_BAD_REQUEST)
                obj.purchased_price = price
            if 'supplier_id' in data or 'supplier' in data:
                sup_ref = data.get('supplier_id') if 'supplier_id' in data else data.get('supplier')
                obj.supplier = resolve_by_id(Supplier, sup_ref) if sup_ref else None
            if 'supplier_name' in data:
                obj.supplier_name = str(data.get('supplier_name') or '').strip()
            elif obj.supplier_id and not obj.supplier_name:
                obj.supplier_name = obj.supplier.name
            if 'purchase_notes' in data:
                obj.purchase_notes = str(data.get('purchase_notes') or '').strip()

        obj.save()
        set_audit_meta(
            request,
            section='طلبات الشراء',
            action_type='update',
            target_name=obj.item_name,
            details=f"عدّل طلب الشراء: {obj.item_name} ({float(obj.quantity):g} {obj.unit})",
        )
        return Response(PurchaseRequestSerializer(obj, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        name = obj.item_name
        qty_label = f"{float(obj.quantity):g} {obj.unit}"
        set_audit_meta(
            request,
            section='طلبات الشراء',
            action_type='delete',
            target_name=name,
            details=f"حذف طلب الشراء: {name} ({qty_label})",
        )
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['post'])
    def mark_purchased(self, request, pk=None):
        target = self.get_object()
        data = request.data
        raw_price = data.get('purchased_price')
        if raw_price in (None, ''):
            raw_price = data.get('price')
        if raw_price in (None, ''):
            return Response(
                {'detail': 'يرجى إدخال سعر الشراء'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        price = to_decimal(raw_price, Decimal('-1'), places=2)
        if price < 0:
            return Response(
                {'detail': 'سعر الشراء يجب أن يكون رقماً صحيحاً غير سالب'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        supplier_ref = data.get('supplier_id') or data.get('supplier')
        supplier_obj = resolve_by_id(Supplier, supplier_ref) if supplier_ref else None
        supplier_name = str(data.get('supplier_name') or '').strip()
        if not supplier_name and supplier_obj is not None:
            supplier_name = supplier_obj.name
        if not supplier_obj and supplier_name:
            supplier_obj = Supplier.objects.filter(name__iexact=supplier_name).first()

        purchase_notes = str(data.get('purchase_notes') or data.get('notes') or '').strip()
        profile = getattr(request, 'user_profile', None)
        purchased_by = ''
        if profile is not None:
            purchased_by = (profile.real_name or profile.username or '').strip()

        with transaction.atomic():
            obj = PurchaseRequest.objects.select_for_update().get(pk=target.pk)
            if obj.status == 'purchased':
                return Response(
                    {'detail': 'تم تسجيل هذا الطلب كمشترا بالفعل'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            obj.purchased_price = price
            obj.supplier = supplier_obj
            obj.supplier_name = supplier_name
            obj.purchase_notes = purchase_notes
            obj.purchased_at = timezone.now()
            obj.purchased_by = purchased_by
            obj.status = 'purchased'
            obj.save()

        supplier_display = obj.supplier_name or (obj.supplier.name if obj.supplier_id else '')
        set_audit_meta(
            request,
            section='طلبات الشراء',
            action_type='status_change',
            target_name=obj.item_name,
            details=(
                f"تم شراء طلب الشراء: {obj.item_name} ({float(obj.quantity):g} {obj.unit}) "
                f"بسعر {float(obj.purchased_price):g} ج.م"
                + (f" — المورد: {supplier_display}" if supplier_display else '')
            ),
            changes=[
                {'field': 'status', 'label': 'الحالة', 'old': 'قيد الانتظار', 'new': 'تم الشراء'},
                {'field': 'purchased_price', 'label': 'سعر الشراء', 'old': '—', 'new': f'{float(obj.purchased_price):g} ج.م'},
                {'field': 'supplier_name', 'label': 'المورد', 'old': '—', 'new': supplier_display or '—'},
                *(
                    [{'field': 'purchase_notes', 'label': 'ملاحظات الشراء', 'old': '—', 'new': purchase_notes}]
                    if purchase_notes
                    else []
                ),
            ],
        )
        return Response(PurchaseRequestSerializer(obj, context={'request': request}).data)


class FinishedGoodsStockViewSet(BasePermViewSet):
    """
    مخزن الإنتاج التام (`GET /api/finished-goods/`، `PATCH /api/finished-goods/<id>/`):
      - يعرض الموديلات التي دخلت المخزن التام (`total_received_pieces > 0`).
      - تحديث رقم الفرشة والوصف متاح لمن يملك `finished_goods_warehouse`.
      - تحديث سعر القطعة (`unit_price`) محمي بصلاحية `manage_finished_goods_prices`.
    """
    queryset = FinishedGoodsStock.objects.select_related('model', 'model__factory').filter(
        model__is_deleted=False,
        total_received_pieces__gt=0,
    )
    serializer_class = FinishedGoodsStockSerializer
    permission_classes = [CanAccessFinishedGoodsWarehouse]
    http_method_names = ['get', 'patch', 'put', 'head', 'options']

    def list(self, request, *args, **kwargs):
        try:
            qs = self.get_queryset()

            factory_filter = (request.query_params.get('factory') or '').strip()
            if factory_filter:
                fac_obj = resolve_by_id(FactoryBrand, factory_filter)
                if fac_obj is not None:
                    qs = qs.filter(model__factory=fac_obj)
                else:
                    qs = qs.filter(model__factory__name__icontains=factory_filter)

            farsha_filter = (request.query_params.get('farsha') or '').strip()
            if farsha_filter:
                if farsha_filter == '__unassigned__':
                    qs = qs.filter(farsha_number='')
                else:
                    qs = qs.filter(farsha_number__iexact=farsha_filter)

            search = (request.query_params.get('search') or '').strip()
            if search:
                qs = qs.filter(
                    Q(model__model_code__icontains=search)
                    | Q(description__icontains=search)
                    | Q(model__model_type__icontains=search)
                    | Q(model__factory__name__icontains=search)
                    | Q(farsha_number__icontains=search)
                )

            serializer = FinishedGoodsStockSerializer(qs, many=True, context={'request': request})
            return Response(serializer.data)
        except Exception:
            logger.exception('Unexpected error in FinishedGoodsStockViewSet.list')
            raise

    def update(self, request, *args, **kwargs):
        try:
            target = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            profile = _safe_actor_user(request)
            changes = []

            parsed_price = None
            if 'unit_price' in data:
                if not can_manage_finished_goods_prices(profile):
                    return Response(
                        {'detail': 'ليس لديك صلاحية إدارة أو تعديل أسعار مخزن الإنتاج التام'},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                try:
                    raw_price = data.get('unit_price')
                    parsed_price = Decimal(str(raw_price if raw_price not in (None, '') else '0'))
                    if not parsed_price.is_finite() or parsed_price < 0:
                        raise InvalidOperation
                    parsed_price = parsed_price.quantize(Decimal('0.01'))
                except (InvalidOperation, ValueError, TypeError):
                    return Response(
                        {'detail': 'سعر القطعة يجب أن يكون رقماً غير سالب'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            with transaction.atomic():
                obj = (
                    FinishedGoodsStock.objects.select_for_update(of=('self',))
                    .select_related('model')
                    .get(pk=target.pk)
                )
                update_fields = ['updated_at']

                if 'unit_price' in data and parsed_price is not None:
                    old_price = obj.unit_price or Decimal('0.00')
                    if parsed_price != old_price:
                        changes.append({
                            'field': 'unit_price',
                            'label': 'سعر القطعة',
                            'old': f'{float(old_price):g}',
                            'new': f'{float(parsed_price):g}',
                        })
                        obj.unit_price = parsed_price
                        update_fields.append('unit_price')

                if 'farsha_number' in data:
                    new_farsha = str(data.get('farsha_number') or '').strip()[:50]
                    old_farsha = obj.farsha_number or ''
                    if new_farsha != old_farsha:
                        changes.append({
                            'field': 'farsha_number',
                            'label': 'رقم الفرشة',
                            'old': f'فرشة #{old_farsha}' if old_farsha else 'غير مسجل',
                            'new': f'فرشة #{new_farsha}' if new_farsha else 'غير مسجل',
                        })
                        obj.farsha_number = new_farsha
                        obj.farsha_assigned_at = timezone.now() if new_farsha else None
                        update_fields.extend(['farsha_number', 'farsha_assigned_at'])

                if 'description' in data:
                    new_desc = str(data.get('description') or '').strip()[:255]
                    old_desc = obj.description or ''
                    if new_desc != old_desc:
                        changes.append({
                            'field': 'description',
                            'label': 'وصف الموديل',
                            'old': old_desc or '—',
                            'new': new_desc or '—',
                        })
                        obj.description = new_desc
                        update_fields.append('description')

                obj.save(update_fields=update_fields)

            set_audit_meta(
                request,
                section='مخزن الإنتاج التام',
                action_type='update',
                target_name=obj.model.model_code,
                details=f"تحديث بيانات مخزن الإنتاج التام للموديل ({obj.model.model_code})",
                changes=changes,
            )
            refreshed = FinishedGoodsStock.objects.select_related('model', 'model__factory').get(pk=obj.pk)
            return Response(FinishedGoodsStockSerializer(refreshed, context={'request': request}).data)
        except Exception:
            logger.exception(
                'Unexpected error in FinishedGoodsStockViewSet.update (kwargs=%r, payload=%r)',
                kwargs,
                getattr(request, 'data', None),
            )
            raise


# ---------------------------------------------------------------------------
# مجموعات الإكسسوارات الجاهزة (Accessory Groups) — فحص الاستخدام والحذف الآمن
# ---------------------------------------------------------------------------

def _load_accessory_groups() -> list:
    setting = SystemSetting.objects.filter(key='accessory_groups').first()
    if setting and isinstance(setting.value, dict):
        raw = setting.value.get('groups')
        if isinstance(raw, list):
            return [g for g in raw if isinstance(g, dict)]
    return []


def _find_accessory_group(groups: list, group_id: str):
    clean_id = str(group_id or '').strip()
    for g in groups:
        if str(g.get('id') or '').strip() == clean_id:
            return g
    return None


def build_accessory_group_usage(group: dict) -> dict:
    """
    يبني تقرير الاستخدام الدقيق لمجموعة إكسسوارات محددة عبر جميع الموديلات النشطة
    (غير المحذوفة) المرتبطة بها عبر `ModelAccessory.source_group_id`.
    """
    group_id = str(group.get('id') or '').strip()
    group_name = str(group.get('name') or group_id).strip()
    rows = list(
        ModelAccessory.objects.filter(
            model__is_deleted=False,
            source_group_id=group_id,
        )
        .select_related('model')
        .order_by('model__model_code', 'id')
    )

    models_map = {}
    models_order = []
    for m_acc in rows:
        model = m_acc.model
        m_pk = model.pk
        if m_pk not in models_map:
            m_ext_id = get_ext_id(model)
            entry = {
                'model_id': m_ext_id,
                'model_pk': m_pk,
                'model_code': model.model_code,
                'model_name': model.model_type or model.model_code,
                'stage': model.status or 'مرحلة التصميم',
                'accessories_count': 0,
                'has_issued_stock': False,
                'accessories': [],
            }
            models_map[m_pk] = entry
            models_order.append(entry)

        entry = models_map[m_pk]
        issued_qty = to_decimal(
            m_acc.issued_quantity if m_acc.is_issued else Decimal('0'),
            Decimal('0'),
            places=3,
        )
        entry['accessories_count'] += 1
        if m_acc.is_issued and issued_qty > 0:
            entry['has_issued_stock'] = True
        entry['accessories'].append({
            'id': get_ext_id(m_acc),
            'pk': m_acc.pk,
            'accessory_id': m_acc.accessory_id_ref or '',
            'accessory_name': m_acc.accessory_name or m_acc.accessory_code or 'إكسسوار',
            'quantity_per_piece': round(float(m_acc.piece_consumption or 0), 3),
            'planned_quantity': round(float(m_acc.planned_quantity or 0), 3),
            'is_issued': bool(m_acc.is_issued),
            'issued_quantity': round(float(issued_qty), 3),
            'unit': m_acc.unit or 'قطعة',
        })

    return {
        'group_id': group_id,
        'group_name': group_name,
        'is_in_use': len(models_order) > 0,
        'models': models_order,
    }


class AccessoryGroupViewSet(viewsets.ViewSet):
    """
    إدارة مجموعات الإكسسوارات الجاهزة مع الحذف الآمن متعدد الموديلات:
    - GET    /api/accessory-groups/
    - POST   /api/accessory-groups/
    - GET    /api/accessory-groups/<id>/
    - DELETE /api/accessory-groups/<id>/                 (يرجع 409 Conflict مهيكلاً إذا كانت مستخدمة)
    - GET    /api/accessory-groups/<id>/usage/           (الموديلات المرتبطة وتفاصيل المصروف)
    - POST   /api/accessory-groups/<id>/resolve-and-delete/ (تنفيذ قرارات كل موديل ذرياً + إرجاع المخزون + AuditLog)
    """

    permission_classes = [IsAuthenticatedProfile]
    lookup_value_regex = r'[^/]+'

    def _can_manage(self, profile) -> bool:
        if profile is None:
            return False
        if is_sudo_account(profile):
            return True
        return bool(
            profile.has_perm('manage_permissions')
            or profile.has_perm('edit_header_settings')
            or profile.has_perm('edit_message_templates')
            or profile.has_perm('accessories_warehouse_edit')
        )

    def _require_manage(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if profile is None:
            return None, Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        if not self._can_manage(profile):
            return profile, Response(
                {'detail': 'ليس لديك صلاحية تعديل أو حذف مجموعات الإكسسوارات.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return profile, None

    def list(self, request):
        ensure_initial_seed()
        return Response(_load_accessory_groups())

    def retrieve(self, request, pk=None):
        ensure_initial_seed()
        group = _find_accessory_group(_load_accessory_groups(), pk)
        if group is None:
            return Response({'detail': 'مجموعة الإكسسوارات غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(group)

    def create(self, request):
        ensure_initial_seed()
        profile, err = self._require_manage(request)
        if err is not None:
            return err
        data = request.data if isinstance(request.data, dict) else {}
        name = str(data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم المجموعة مطلوب.'}, status=status.HTTP_400_BAD_REQUEST)
        raw_items = data.get('items') if isinstance(data.get('items'), list) else []
        clean_items = []
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            acc_id = str(entry.get('accessory_id') or '').strip()
            if not acc_id:
                continue
            try:
                cons = max(0.0, float(entry.get('piece_consumption') or 0))
            except (TypeError, ValueError):
                cons = 1.0
            clean_items.append({'accessory_id': acc_id, 'piece_consumption': cons})

        group_id = str(data.get('id') or '').strip() or generate_client_id('ag')
        new_group = {
            'id': group_id,
            'name': name,
            'items': clean_items,
        }
        desc = str(data.get('description') or '').strip()
        if desc:
            new_group['description'] = desc

        from .cache_version import bump_cache_version
        with transaction.atomic():
            setting = SystemSetting.objects.select_for_update().filter(key='accessory_groups').first()
            groups = (
                list(setting.value.get('groups', []))
                if setting and isinstance(setting.value, dict) and isinstance(setting.value.get('groups'), list)
                else []
            )
            if _find_accessory_group(groups, group_id) is not None:
                return Response({'detail': 'معرف المجموعة مستخدم بالفعل.'}, status=status.HTTP_400_BAD_REQUEST)
            groups.append(new_group)
            SystemSetting.objects.update_or_create(
                key='accessory_groups',
                defaults={'value': {'groups': groups}},
            )
        bump_cache_version('state')
        log_action(
            request,
            section='الإعدادات',
            action_type='create',
            target_name=name,
            details=f"أنشأ مجموعة الإكسسوارات الجاهزة «{name}» ({len(clean_items)} عنصر)",
            user=profile,
        )
        return Response(new_group, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['get'], url_path='usage')
    def usage(self, request, pk=None):
        """GET /api/accessory-groups/<id>/usage/"""
        ensure_initial_seed()
        group = _find_accessory_group(_load_accessory_groups(), pk)
        if group is None:
            return Response({'detail': 'مجموعة الإكسسوارات غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(build_accessory_group_usage(group))

    def destroy(self, request, pk=None):
        """
        DELETE /api/accessory-groups/<id>/
        - إذا كانت المجموعة مستخدمة في أي موديل نشط: يرجع HTTP 409 Conflict مع بيانات الاستخدام كاملة (بدون حذف).
        - إذا كانت غير مستخدمة: يحذفها بأمان ويسجّل حركة في AuditLog.
        """
        ensure_initial_seed()
        profile, err = self._require_manage(request)
        if err is not None:
            return err

        from .cache_version import bump_cache_version
        with transaction.atomic():
            setting = SystemSetting.objects.select_for_update().filter(key='accessory_groups').first()
            groups = (
                list(setting.value.get('groups', []))
                if setting and isinstance(setting.value, dict) and isinstance(setting.value.get('groups'), list)
                else []
            )
            target = _find_accessory_group(groups, pk)
            if target is None:
                return Response({'detail': 'مجموعة الإكسسوارات غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)

            usage_payload = build_accessory_group_usage(target)
            if usage_payload['is_in_use']:
                return Response(
                    {
                        'detail': (
                            f"هذه المجموعة «{usage_payload['group_name']}» مستخدمة في "
                            f"{len(usage_payload['models'])} موديل ولا يمكن حذفها مباشرة."
                        ),
                        'code': 'accessory_group_in_use',
                        **usage_payload,
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            group_id = usage_payload['group_id']
            group_name = usage_payload['group_name']
            updated_groups = [g for g in groups if str(g.get('id') or '').strip() != group_id]
            SystemSetting.objects.update_or_create(
                key='accessory_groups',
                defaults={'value': {'groups': updated_groups}},
            )

        bump_cache_version('state')
        log_action(
            request,
            section='الإعدادات',
            action_type='delete',
            target_name=group_name,
            details=f"حذف مجموعة الإكسسوارات «{group_name}» (غير مستخدمة في أي موديل)",
            changes=[
                {'field': 'accessory_group', 'label': 'المجموعة المحذوفة', 'old': group_name, 'new': 'محذوفة'},
            ],
            user=profile,
        )
        return Response({
            'status': 'deleted',
            'group_id': group_id,
            'group_name': group_name,
            'accessory_groups': updated_groups,
        })

    @action(detail=True, methods=['post'], url_path='resolve-and-delete')
    def resolve_and_delete(self, request, pk=None):
        """
        POST /api/accessory-groups/<id>/resolve-and-delete/
        Accepts: { "resolutions": [{ "model_id": "...", "action": "detach_keep_accessories" | "remove_and_refund" }] }
        """
        ensure_initial_seed()
        profile, err = self._require_manage(request)
        if err is not None:
            return err

        data = request.data if isinstance(request.data, dict) else {}
        raw_resolutions = data.get('resolutions')
        if not isinstance(raw_resolutions, list):
            return Response(
                {'detail': 'يجب إرسال قائمة resolutions تحدد الإجراء لكل موديل مرتبط بالمجموعة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        allowed_actions = {'detach_keep_accessories', 'remove_and_refund'}
        parsed_resolutions = {}
        for item in raw_resolutions:
            if not isinstance(item, dict):
                return Response({'detail': 'صيغة resolutions غير صالحة.'}, status=status.HTTP_400_BAD_REQUEST)
            m_ref = str(item.get('model_id') or '').strip()
            act = str(item.get('action') or '').strip()
            if not m_ref or act not in allowed_actions:
                return Response(
                    {
                        'detail': 'كل عنصر في resolutions يجب أن يحتوي على model_id وإجراء صالح (detach_keep_accessories أو remove_and_refund).'
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            parsed_resolutions[m_ref] = act

        from .cache_version import bump_cache_version
        from .views_models import _apply_post_issue_accessory_stock_delta

        actor_name = safe_actor_name(profile, fallback='مسؤول الإعدادات')
        detached_models = []
        removed_models = []
        total_refunded_qty = Decimal('0')
        audit_changes = []

        with transaction.atomic():
            setting = SystemSetting.objects.select_for_update().filter(key='accessory_groups').first()
            groups = (
                list(setting.value.get('groups', []))
                if setting and isinstance(setting.value, dict) and isinstance(setting.value.get('groups'), list)
                else []
            )
            target = _find_accessory_group(groups, pk)
            if target is None:
                return Response({'detail': 'مجموعة الإكسسوارات غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)

            group_id = str(target.get('id') or '').strip()
            group_name = str(target.get('name') or group_id).strip()

            # قفل صفوف ModelAccessory المرتبطة بالمجموعة بدون أي join قابل للـ NULL (آمن تماماً على PostgreSQL)
            locked_m_accs = list(
                ModelAccessory.objects.select_for_update(of=('self',))
                .filter(model__is_deleted=False, source_group_id=group_id)
                .order_by('id')
            )

            model_pks = sorted({ma.model_id for ma in locked_m_accs})
            locked_models = {
                m.pk: m
                for m in ModelItem.objects.select_for_update().filter(pk__in=model_pks).order_by('pk')
            }

            accs_by_model = {}
            for ma in locked_m_accs:
                accs_by_model.setdefault(ma.model_id, []).append(ma)

            # التحقق الصارم من وجود قرار صريح لكل موديل مرتبط قبل تنفيذ أي تعديل
            model_actions = {}
            missing_models = []
            for m_pk in model_pks:
                model = locked_models[m_pk]
                ext_id = get_ext_id(model)
                chosen = (
                    parsed_resolutions.get(ext_id)
                    or parsed_resolutions.get(str(model.pk))
                    or (parsed_resolutions.get(str(model.client_id)) if model.client_id else None)
                )
                if not chosen:
                    missing_models.append({'model_id': ext_id, 'model_code': model.model_code})
                else:
                    model_actions[m_pk] = chosen

            if missing_models:
                return Response(
                    {
                        'detail': 'يجب تحديد إجراء واضح لكل موديل مرتبط بهذه المجموعة قبل إتمام الحذف.',
                        'missing_models': missing_models,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            for m_pk in model_pks:
                model = locked_models[m_pk]
                m_accs = accs_by_model.get(m_pk, [])
                chosen_action = model_actions[m_pk]

                if chosen_action == 'detach_keep_accessories':
                    for m_acc in m_accs:
                        m_acc.source_group_id = ''
                        m_acc.source_group_name = ''
                        m_acc.save(update_fields=['source_group_id', 'source_group_name'])
                    detached_models.append({
                        'model_id': get_ext_id(model),
                        'model_code': model.model_code,
                        'accessories_count': len(m_accs),
                    })
                    audit_changes.append({
                        'field': f'model_{model.pk}',
                        'label': f'موديل {model.model_code}',
                        'old': f'مرتبط بمجموعة {group_name} ({len(m_accs)} إكسسوار)',
                        'new': 'فك الربط وإبقاء الإكسسوارات كإكسسوارات منفصلة',
                    })
                else:  # remove_and_refund
                    model_refunded_qty = Decimal('0')
                    for m_acc in m_accs:
                        acc_label = m_acc.accessory_name or m_acc.accessory_code or 'إكسسوار'
                        if m_acc.is_issued:
                            refund_qty = to_decimal(
                                m_acc.issued_quantity if m_acc.issued_quantity else m_acc.planned_quantity,
                                Decimal('0'),
                                places=3,
                            )
                            acc_wh = (
                                resolve_by_id(Accessory, m_acc.accessory_id_ref)
                                if m_acc.accessory_id_ref
                                else None
                            )
                            if acc_wh is not None and refund_qty > 0:
                                locked_acc = Accessory.objects.select_for_update().get(pk=acc_wh.pk)
                                _apply_post_issue_accessory_stock_delta(
                                    model=model,
                                    acc_item=locked_acc,
                                    delta_qty=-refund_qty,
                                    acc_label=acc_label,
                                    old_qty=refund_qty,
                                    new_qty=Decimal('0'),
                                    reason=f'حذف مجموعة الإكسسوارات ({group_name}) وإرجاع المستهلك للمخزن',
                                    user_name=actor_name,
                                )
                                model_refunded_qty += refund_qty
                                total_refunded_qty += refund_qty
                        m_acc.delete()

                    removed_models.append({
                        'model_id': get_ext_id(model),
                        'model_code': model.model_code,
                        'accessories_removed': len(m_accs),
                        'refunded_quantity': float(model_refunded_qty),
                    })
                    audit_changes.append({
                        'field': f'model_{model.pk}',
                        'label': f'موديل {model.model_code}',
                        'old': f'مرتبط بمجموعة {group_name} ({len(m_accs)} إكسسوار)',
                        'new': (
                            f'إزالة الإكسسوارات وإرجاع {float(model_refunded_qty):g} للمخزن'
                            if model_refunded_qty > 0
                            else 'إزالة الإكسسوارات وتحرير الحجز'
                        ),
                    })

            sync_reserved_quantities()

            updated_groups = [g for g in groups if str(g.get('id') or '').strip() != group_id]
            SystemSetting.objects.update_or_create(
                key='accessory_groups',
                defaults={'value': {'groups': updated_groups}},
            )

        bump_cache_version('state')
        log_action(
            request,
            section='الإعدادات',
            action_type='delete',
            target_name=group_name,
            details=(
                f"حذف مجموعة الإكسسوارات «{group_name}» مع معالجة {len(model_pks)} موديل: "
                f"فك ربط {len(detached_models)} موديل، وإزالة/إرجاع {len(removed_models)} موديل "
                f"(إجمالي المرتجع للمخزن: {float(total_refunded_qty):g})"
            ),
            changes=audit_changes,
            user=profile,
        )
        return Response({
            'status': 'deleted',
            'group_id': group_id,
            'group_name': group_name,
            'detached_models': detached_models,
            'removed_models': removed_models,
            'total_refunded_quantity': float(total_refunded_qty),
            'accessory_groups': updated_groups,
        })


class FabricCycleCountListCreateView(APIView):
    """
    الجرد الفعلي الدوري وتسوية الميزان لمخزن القماش (Periodic Physical Fabric Cycle Count):
    - GET  /api/fabric-cycle-counts/  -> قائمة جلسات الجرد السابقة مع البنود (بدون N+1)
    - POST /api/fabric-cycle-counts/  -> تسجيل جلسة جرد وتسوية أرصدة القماش ذرياً
    """
    permission_classes = [CanPerformFabricCycleCount]

    def get(self, request):
        sessions = (
            FabricCycleCountSession.objects.all()
            .prefetch_related('items', 'items__fabric_color')
            .order_by('-created_at', '-id')
        )
        return Response(
            FabricCycleCountSessionSerializer(
                sessions, many=True, context={'request': request}
            ).data
        )

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        raw_items = data.get('items')
        if not isinstance(raw_items, list) or len(raw_items) == 0:
            return Response(
                {'error': 'يجب إدخال لون واحد على الأقل لتسجيل الجرد الفعلي.', 'detail': 'يجب إدخال لون واحد على الأقل لتسجيل الجرد الفعلي.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        today_str = timezone.localdate().strftime('%Y/%m/%d')
        title = str(data.get('title') or '').strip() or f'جرد مخزن القماش — {today_str}'
        title = title[:200]
        session_note = str(data.get('note') or '').strip()

        profile = getattr(request, 'user_profile', None)
        actor_name = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or 'مسؤول المخزن'
        )
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        parsed_items = []
        seen_color_pks = set()
        for idx, raw in enumerate(raw_items):
            if not isinstance(raw, dict):
                return Response(
                    {'error': f'صيغة البند رقم {idx + 1} غير صالحة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            color_ref = raw.get('fabric_color_id') or raw.get('color_id')
            if not color_ref:
                return Response(
                    {'error': f'يجب تحديد لون القماش في البند رقم {idx + 1}.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            col_obj = resolve_by_id(FabricColor, color_ref)
            if col_obj is None:
                return Response(
                    {'error': f'لون القماش غير موجود ({color_ref}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if col_obj.pk in seen_color_pks:
                return Response(
                    {'error': f'تكرار لون القماش ({col_obj.color_code}) داخل نفس جلسة الجرد غير مسموح.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            seen_color_pks.add(col_obj.pk)

            raw_actual = raw.get('actual_scale_kg')
            if raw_actual is None or str(raw_actual).strip() == '':
                return Response(
                    {'error': f'يجب إدخال الوزن الفعلي على الميزان للون ({col_obj.color_code}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            actual_dec = to_dec(raw_actual, Decimal('-1'), places=3)
            if actual_dec < Decimal('0'):
                return Response(
                    {'error': f'الوزن الفعلي على الميزان لا يمكن أن يكون سالباً للون ({col_obj.color_code}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            item_note = str(raw.get('note') or '').strip()
            parsed_items.append({
                'color_pk': col_obj.pk,
                'actual_scale_kg': actual_dec,
                'note': item_note,
            })

        sorted_pks = sorted(seen_color_pks)
        significant_shortages = []
        audit_changes = []

        with suppress_anomaly_recording():
            with transaction.atomic():
                locked_colors = {
                    c.pk: c
                    for c in FabricColor.objects.select_for_update(of=('self',))
                    .filter(pk__in=sorted_pks)
                    .order_by('pk')
                }
                fabric_ids = {c.fabric_id for c in locked_colors.values() if c.fabric_id}
                fabrics_by_id = {
                    f.pk: f for f in Fabric.objects.filter(pk__in=fabric_ids)
                }

                total_items_counted = 0
                items_with_variance = 0
                total_shortage_kg = Decimal('0.000')
                total_surplus_kg = Decimal('0.000')
                item_rows_to_create = []

                for entry in parsed_items:
                    col = locked_colors.get(entry['color_pk'])
                    if col is None:
                        continue
                    fabric = fabrics_by_id.get(col.fabric_id)
                    fab_name = (fabric.name if fabric else '') or ''
                    unit_lbl = (fabric.unit if fabric and fabric.unit else 'كجم')
                    code_str = col.color_code or ''
                    name_str = col.color_name or ''
                    base_label = f'{fab_name} - {code_str}' if (fab_name and code_str) else (fab_name or code_str)
                    fabric_label = (f'{base_label} ({name_str})' if name_str else base_label)[:200]

                    system_before = to_dec(col.quantity, Decimal('0'), places=3)
                    actual_scale = entry['actual_scale_kg']
                    variance_kg = (actual_scale - system_before).quantize(Decimal('0.001'))

                    if system_before > Decimal('0'):
                        raw_pct = ((variance_kg / system_before) * Decimal('100')).quantize(
                            Decimal('0.01'), rounding=ROUND_HALF_UP
                        )
                        variance_pct = max(Decimal('-999999.99'), min(Decimal('999999.99'), raw_pct))
                    elif variance_kg > Decimal('0'):
                        variance_pct = Decimal('100.00')
                    else:
                        variance_pct = Decimal('0.00')

                    total_items_counted += 1
                    has_variance = abs(variance_kg) >= Decimal('0.001')
                    if has_variance:
                        items_with_variance += 1
                        if variance_kg < Decimal('0'):
                            total_shortage_kg = (total_shortage_kg + abs(variance_kg)).quantize(Decimal('0.001'))
                        else:
                            total_surplus_kg = (total_surplus_kg + variance_kg).quantize(Decimal('0.001'))

                        col.quantity = float(actual_scale)
                        col.save(update_fields=['quantity'])

                        txn_note = (
                            f'تسوية جرد فعلي (ميزان) — {title}: '
                            f'من {fmt_dec(system_before)} إلى {fmt_dec(actual_scale)} كجم'
                        )
                        if entry['note']:
                            txn_note += f' | {entry["note"]}'

                        FabricTransaction.objects.create(
                            color=col,
                            fabric=fabric,
                            model=None,
                            model_code_ref='',
                            notes=txn_note,
                            operation='add' if variance_kg > Decimal('0') else 'deduct',
                            amount=float(abs(variance_kg)),
                            unit_price_snapshot=col.price_per_unit or 0,
                            supplier=None,
                            timestamp=now_str,
                        )

                        audit_changes.append({
                            'field': f'color_{col.pk}',
                            'label': fabric_label,
                            'old': f'{fmt_dec(system_before)} {unit_lbl}',
                            'new': f'{fmt_dec(actual_scale)} {unit_lbl} ({("+" if variance_kg > 0 else "")}{fmt_dec(variance_kg)} {unit_lbl})',
                        })

                        if variance_kg < Decimal('0') and (
                            abs(variance_kg) >= Decimal('5') or abs(variance_pct) >= Decimal('2')
                        ):
                            significant_shortages.append({
                                'color_pk': col.pk,
                                'fabric_id': col.fabric_id,
                                'fabric_name': fab_name,
                                'color_code': code_str,
                                'color_name': name_str,
                                'unit': unit_lbl,
                                'fabric_label': fabric_label,
                                'system_before': system_before,
                                'actual_scale': actual_scale,
                                'variance_kg': variance_kg,
                                'variance_pct': variance_pct,
                            })

                    item_rows_to_create.append({
                        'fabric_color': col,
                        'fabric_label': fabric_label,
                        'system_kg_before': system_before,
                        'actual_scale_kg': actual_scale,
                        'variance_kg': variance_kg,
                        'variance_pct': variance_pct,
                        'note': entry['note'],
                    })

                session = FabricCycleCountSession.objects.create(
                    title=title,
                    note=session_note,
                    total_items_counted=total_items_counted,
                    items_with_variance=items_with_variance,
                    total_shortage_kg=total_shortage_kg,
                    total_surplus_kg=total_surplus_kg,
                    created_by=actor_name[:150],
                )

                FabricCycleCountItem.objects.bulk_create([
                    FabricCycleCountItem(session=session, **row)
                    for row in item_rows_to_create
                ])

                sync_reserved_quantities()

                summary_details = (
                    f'اعتماد الجرد الفعلي (ميزان): {title} — '
                    f'تم جرد {total_items_counted} لون، فروقات: {items_with_variance}، '
                    f'إجمالي العجز: -{fmt_dec(total_shortage_kg)} كجم، '
                    f'إجمالي الزيادة: +{fmt_dec(total_surplus_kg)} كجم'
                )
                if session_note:
                    summary_details += f' | ملاحظات: {session_note}'

                log_action(
                    request,
                    section='مخزن القماش',
                    action_type='fabric_cycle_count',
                    target_name=title,
                    details=summary_details,
                    changes=audit_changes,
                    user=profile,
                    include_sudo=True,
                )

        # Outside suppress_anomaly_recording(): notify MaterialAnomalyEvent on significant shortages
        anomalies_created = 0
        for shortage in significant_shortages:
            v_kg = shortage['variance_kg']
            v_pct = shortage['variance_pct']
            record_material_anomaly(
                anomaly_type='manual_stock_adjustment',
                severity='critical' if abs(v_kg) >= Decimal('20') else 'high',
                material_type='fabric',
                material_id_snapshot=str(shortage['color_pk']),
                material_name_snapshot=shortage['fabric_label'],
                before_payload={
                    'target_kind': 'fabric_color',
                    'action': 'cycle_count',
                    'session_id': session.pk,
                    'session_title': session.title,
                    'color_id': shortage['color_pk'],
                    'fabric_id': shortage['fabric_id'],
                    'fabric_name': shortage['fabric_name'],
                    'color_code': shortage['color_code'],
                    'color_name': shortage['color_name'],
                    'unit': shortage['unit'],
                    'warehouse_stock': float(shortage['system_before']),
                },
                after_payload={
                    'target_kind': 'fabric_color',
                    'action': 'cycle_count',
                    'session_id': session.pk,
                    'session_title': session.title,
                    'color_id': shortage['color_pk'],
                    'fabric_id': shortage['fabric_id'],
                    'fabric_name': shortage['fabric_name'],
                    'color_code': shortage['color_code'],
                    'color_name': shortage['color_name'],
                    'unit': shortage['unit'],
                    'warehouse_stock': float(shortage['actual_scale']),
                    'variance_kg': float(v_kg),
                    'variance_pct': float(v_pct),
                },
                stock_delta=v_kg,
                actor_profile=profile,
            )
            anomalies_created += 1

        bump_cache_version('state', 'notifications')
        session = (
            FabricCycleCountSession.objects.prefetch_related('items', 'items__fabric_color')
            .get(pk=session.pk)
        )
        serialized = FabricCycleCountSessionSerializer(session, context={'request': request}).data
        serialized['anomalies_created_count'] = anomalies_created
        return Response(serialized, status=status.HTTP_201_CREATED)


class AccessoryCycleCountListCreateView(APIView):
    """
    الجرد الفعلي الدوري وتسوية الأرصدة لمخزن الإكسسوارات (Periodic Physical Accessories Cycle Count):
    - GET  /api/accessory-cycle-counts/  -> قائمة جلسات الجرد السابقة مع البنود (بدون N+1)
    - POST /api/accessory-cycle-counts/  -> تسجيل جلسة جرد وتسوية أرصدة الإكسسوارات ذرياً
    """
    permission_classes = [CanPerformAccessoryCycleCount]

    def get(self, request):
        sessions = (
            AccessoryCycleCountSession.objects.all()
            .prefetch_related('items', 'items__accessory')
            .order_by('-created_at', '-id')
        )
        return Response(
            AccessoryCycleCountSessionSerializer(
                sessions, many=True, context={'request': request}
            ).data
        )

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        raw_items = data.get('items')
        if not isinstance(raw_items, list) or len(raw_items) == 0:
            return Response(
                {
                    'error': 'يجب إدخال صنف إكسسوار واحد على الأقل لتسجيل الجرد الفعلي.',
                    'detail': 'يجب إدخال صنف إكسسوار واحد على الأقل لتسجيل الجرد الفعلي.',
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        today_str = timezone.localdate().strftime('%Y/%m/%d')
        title = str(data.get('title') or '').strip() or f'جرد مخزن الإكسسوارات — {today_str}'
        title = title[:200]
        session_note = str(data.get('note') or '').strip()

        profile = getattr(request, 'user_profile', None)
        actor_name = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or 'مسؤول المخزن'
        )
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        parsed_items = []
        seen_acc_pks = set()
        for idx, raw in enumerate(raw_items):
            if not isinstance(raw, dict):
                return Response(
                    {'error': f'صيغة البند رقم {idx + 1} غير صالحة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            acc_ref = raw.get('accessory_id') or raw.get('id')
            if not acc_ref:
                return Response(
                    {'error': f'يجب تحديد صنف الإكسسوار في البند رقم {idx + 1}.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            acc_obj = resolve_by_id(Accessory, acc_ref)
            if acc_obj is None:
                return Response(
                    {'error': f'صنف الإكسسوار غير موجود ({acc_ref}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if acc_obj.pk in seen_acc_pks:
                return Response(
                    {'error': f'تكرار صنف الإكسسوار ({acc_obj.code or acc_obj.name}) داخل نفس جلسة الجرد غير مسموح.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            seen_acc_pks.add(acc_obj.pk)

            raw_actual = raw.get('actual_counted_qty')
            if raw_actual is None or str(raw_actual).strip() == '':
                return Response(
                    {'error': f'يجب إدخال الكمية الفعلية للصنف ({acc_obj.code or acc_obj.name}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            actual_dec = to_dec(raw_actual, Decimal('-1'), places=3)
            if actual_dec < Decimal('0'):
                return Response(
                    {'error': f'الكمية الفعلية بالجرد لا يمكن أن تكون سالبة للصنف ({acc_obj.code or acc_obj.name}).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            item_note = str(raw.get('note') or '').strip()
            parsed_items.append({
                'accessory_pk': acc_obj.pk,
                'actual_counted_qty': actual_dec,
                'note': item_note,
            })

        sorted_pks = sorted(seen_acc_pks)
        significant_shortages = []
        audit_changes = []

        with suppress_anomaly_recording():
            with transaction.atomic():
                locked_accessories = {
                    a.pk: a
                    for a in Accessory.objects.select_for_update(of=('self',))
                    .filter(pk__in=sorted_pks)
                    .order_by('pk')
                }

                total_items_counted = 0
                items_with_variance = 0
                total_shortage_qty = Decimal('0.000')
                total_surplus_qty = Decimal('0.000')
                item_rows_to_create = []

                for entry in parsed_items:
                    acc = locked_accessories.get(entry['accessory_pk'])
                    if acc is None:
                        continue
                    code_str = (acc.code or '').strip()
                    name_str = (acc.name or '').strip()
                    unit_lbl = (acc.unit or 'قطعة').strip() or 'قطعة'
                    accessory_label = (f'{name_str} ({code_str})' if code_str else name_str)[:200]

                    system_before = to_dec(acc.current_stock, Decimal('0'), places=3)
                    actual_counted = entry['actual_counted_qty']
                    variance_qty = (actual_counted - system_before).quantize(
                        Decimal('0.001'), rounding=ROUND_HALF_UP
                    )

                    if system_before > Decimal('0'):
                        raw_pct = ((variance_qty / system_before) * Decimal('100')).quantize(
                            Decimal('0.01'), rounding=ROUND_HALF_UP
                        )
                        variance_pct = max(Decimal('-999999.99'), min(Decimal('999999.99'), raw_pct))
                    elif variance_qty > Decimal('0'):
                        variance_pct = Decimal('100.00')
                    else:
                        variance_pct = Decimal('0.00')

                    total_items_counted += 1
                    has_variance = abs(variance_qty) >= Decimal('0.001')
                    if has_variance:
                        items_with_variance += 1
                        if variance_qty < Decimal('0'):
                            total_shortage_qty = (total_shortage_qty + abs(variance_qty)).quantize(
                                Decimal('0.001'), rounding=ROUND_HALF_UP
                            )
                        else:
                            total_surplus_qty = (total_surplus_qty + variance_qty).quantize(
                                Decimal('0.001'), rounding=ROUND_HALF_UP
                            )

                        acc.current_stock = actual_counted
                        acc.save(update_fields=['current_stock'])

                        txn_note = (
                            f'تسوية جرد فعلي — {title}: '
                            f'من {fmt_dec(system_before)} إلى {fmt_dec(actual_counted)} {unit_lbl}'
                        )
                        if entry['note']:
                            txn_note += f' | {entry["note"]}'

                        AccessoryTransaction.objects.create(
                            accessory=acc,
                            accessory_code=acc.code or '',
                            accessory_name=acc.name or '',
                            operation='add' if variance_qty > Decimal('0') else 'deduct',
                            amount=abs(variance_qty),
                            model=None,
                            model_code_ref='',
                            notes=txn_note,
                            unit_price_snapshot=acc.price_per_unit or 0,
                            supplier=None,
                            timestamp=now_str,
                        )

                        audit_changes.append({
                            'field': f'accessory_{acc.pk}',
                            'label': accessory_label,
                            'old': f'{fmt_dec(system_before)} {unit_lbl}',
                            'new': f'{fmt_dec(actual_counted)} {unit_lbl} ({("+" if variance_qty > 0 else "")}{fmt_dec(variance_qty)} {unit_lbl})',
                        })

                        min_thr = to_dec(acc.min_threshold, Decimal('0'), places=3)
                        if variance_qty < Decimal('0') and (
                            abs(variance_qty) >= Decimal('50')
                            or abs(variance_pct) >= Decimal('2')
                            or (min_thr > Decimal('0') and abs(variance_qty) >= min_thr)
                        ):
                            significant_shortages.append({
                                'accessory_pk': acc.pk,
                                'accessory_code': code_str,
                                'accessory_name': name_str,
                                'unit': unit_lbl,
                                'accessory_label': accessory_label,
                                'system_before': system_before,
                                'actual_counted': actual_counted,
                                'variance_qty': variance_qty,
                                'variance_pct': variance_pct,
                            })

                    item_rows_to_create.append({
                        'accessory': acc,
                        'accessory_label': accessory_label,
                        'unit': unit_lbl[:50],
                        'system_qty_before': system_before,
                        'actual_counted_qty': actual_counted,
                        'variance_qty': variance_qty,
                        'variance_pct': variance_pct,
                        'note': entry['note'],
                    })

                session = AccessoryCycleCountSession.objects.create(
                    title=title,
                    note=session_note,
                    total_items_counted=total_items_counted,
                    items_with_variance=items_with_variance,
                    total_shortage_qty=total_shortage_qty,
                    total_surplus_qty=total_surplus_qty,
                    created_by=actor_name[:150],
                )

                AccessoryCycleCountItem.objects.bulk_create([
                    AccessoryCycleCountItem(session=session, **row)
                    for row in item_rows_to_create
                ])

                sync_reserved_quantities()

                summary_details = (
                    f'اعتماد الجرد الفعلي لمخزن الإكسسوارات: {title} — '
                    f'تم جرد {total_items_counted} صنف، فروقات: {items_with_variance}، '
                    f'إجمالي العجز: -{fmt_dec(total_shortage_qty)}، '
                    f'إجمالي الزيادة: +{fmt_dec(total_surplus_qty)}'
                )
                if session_note:
                    summary_details += f' | ملاحظات: {session_note}'

                log_action(
                    request,
                    section='مخزن الإكسسوارات',
                    action_type='accessory_cycle_count',
                    target_name=title,
                    details=summary_details,
                    changes=audit_changes,
                    user=profile,
                    include_sudo=True,
                )

        # Outside suppress_anomaly_recording(): notify MaterialAnomalyEvent on significant shortages
        anomalies_created = 0
        for shortage in significant_shortages:
            v_qty = shortage['variance_qty']
            v_pct = shortage['variance_pct']
            record_material_anomaly(
                anomaly_type='manual_stock_adjustment',
                severity='critical' if abs(v_qty) >= Decimal('100') else 'high',
                material_type='accessory',
                material_id_snapshot=str(shortage['accessory_pk']),
                material_name_snapshot=shortage['accessory_label'],
                before_payload={
                    'target_kind': 'accessory',
                    'action': 'cycle_count',
                    'session_id': session.pk,
                    'session_title': session.title,
                    'accessory_id': shortage['accessory_pk'],
                    'accessory_code': shortage['accessory_code'],
                    'accessory_name': shortage['accessory_name'],
                    'unit': shortage['unit'],
                    'warehouse_stock': float(shortage['system_before']),
                },
                after_payload={
                    'target_kind': 'accessory',
                    'action': 'cycle_count',
                    'session_id': session.pk,
                    'session_title': session.title,
                    'accessory_id': shortage['accessory_pk'],
                    'accessory_code': shortage['accessory_code'],
                    'accessory_name': shortage['accessory_name'],
                    'unit': shortage['unit'],
                    'warehouse_stock': float(shortage['actual_counted']),
                    'variance_qty': float(v_qty),
                    'variance_pct': float(v_pct),
                },
                stock_delta=v_qty,
                actor_profile=profile,
            )
            anomalies_created += 1

        bump_cache_version('state', 'notifications')
        session = (
            AccessoryCycleCountSession.objects.prefetch_related('items', 'items__accessory')
            .get(pk=session.pk)
        )
        serialized = AccessoryCycleCountSessionSerializer(session, context={'request': request}).data
        serialized['anomalies_created_count'] = anomalies_created
        return Response(serialized, status=status.HTTP_201_CREATED)





