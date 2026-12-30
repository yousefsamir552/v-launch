from collections import defaultdict
from decimal import ROUND_HALF_UP
from .views_common import *
from .views_common import _truthy_permission_keys, _accessory_price_snapshot, _safe_actor_user
from .services_pipeline import refund_model_consumed_inventory

logger = logging.getLogger(__name__)
from .permissions import (
    CanRollbackModelStage,
    can_rollback_model_stage,
    CanAccessModelSecondaryRequirements,
    can_resolve_material_anomalies,
    can_confirm_accessories_ready,
)
from .cache_version import bump_cache_version
from .services_accessories_gate import (
    check_accessories_readiness_gate,
    record_accessories_gate_override,
)
from .services_anomaly import record_material_anomaly
from .services_fabric_ledger import (
    compute_fabric_ledger_for_models,
    fmt_dec,
    get_model_color_fabric_ledger,
    to_dec,
)
from .services_rollback import build_rollback_preview, execute_model_stage_rollback
from .services_tasks import (
    ModelStageBlockedError,
    assert_model_not_blocked_for_stage,
    stage_blocked_response,
)
from .models_production import (
    CUTTING_DISPOSITION_TYPE_LABELS,
    CuttingFabricDisposition,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
)
from .serializers import CuttingFabricDispositionSerializer
from .services_routing import (
    QC_STAGE_TO_ROUTING_KEY,
    RoutingValidationError,
    advance_custom_model_pieces_at_stage,
    advance_pieces_after_cutting,
    advance_routing_group_stage,
    advance_routing_piece,
    build_routing_conversion_preview,
    convert_legacy_model_to_dynamic_routing,
    derive_part_composition_from_routing_payload,
    get_model_cutting_units,
    get_piece_current_step,
    get_piece_ordered_steps,
    get_routing_group_expected_quantity,
    get_routing_piece_expected_quantity,
    get_sewing_ready_units,
    save_model_routing,
    serialize_model_routing,
    sync_custom_model_status,
    validate_and_compile_routing_payload,
)

DESIGN_STAGES = ('مرحلة التصميم', 'تصميم')


def _apply_post_cutting_requirement_stock_delta(
    model,
    color_obj,
    delta_qty,
    part_name,
    old_qty,
    new_qty,
    user_name='مسؤول التصميم',
    *,
    new_total_planned_for_color=None,
    actual_cut_kg=None,
    actual_net_issued_kg=None,
    has_cutting_spreads: bool = False,
    is_delete: bool = False,
    remaining_color_reqs_count: int = 1,
):
    """مزامنة مخزن القماش وسجل الحركات والخط الزمني ذرياً عند تعديل/إضافة/حذف قماش لموديل مصروف.

    يجب استدعاؤها داخل ``transaction.atomic()`` بعد قفل ``color_obj`` بـ ``select_for_update(of=('self',))``.
    - جميع الحسابات بدقة Decimal(0.001).
    - ``delta_qty > 0``: صرف تكميلي من المخزن (``deduct``) مع رفض العملية بـ ValueError إن لم يكفِ الرصيد.
    - ``delta_qty < 0`` أو ``is_delete``:
      1) حارس صلب ضد تقليل الوزن المخطط أقل من المقصوص فعلياً في الفرشات، أو حذف لون عليه فرشات قص.
      2) سقف إرجاع آمن: لا يُسترد للمخزن أكثر من ``max(0, actual_net_issued_kg - max(new_total_planned, actual_cut_kg))``
         لمنع إرجاع أوزان وهمية للموديلات التاريخية ناقصة الخصم.
    """
    delta = to_dec(delta_qty, Decimal('0'), places=3)
    old_q = to_dec(old_qty, Decimal('0'), places=3)
    new_q = to_dec(new_qty, Decimal('0'), places=3)

    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    old_stock = to_dec(color_obj.quantity, Decimal('0'), places=3)
    fabric_name = getattr(color_obj.fabric, 'name', '') if color_obj.fabric_id else ''
    unit_label = (getattr(color_obj.fabric, 'unit', 'كجم') if color_obj.fabric_id else 'كجم') or 'كجم'
    color_code = (getattr(color_obj, 'color_code', '') or '').strip()
    color_name = (getattr(color_obj, 'color_name', '') or '').strip()
    color_label = f'{fabric_name} - {color_code or color_name}'.strip(' -')
    if color_code and color_name:
        color_label = f'{fabric_name} - {color_code} ({color_name})'.strip(' -')
    part_label = (part_name or 'متطلب قماش').strip()
    supplier_obj = resolve_supplier_link(
        None,
        getattr(color_obj.fabric, 'supplier_id_ref', None) if color_obj.fabric_id else None,
        getattr(color_obj.fabric, 'supplier', None) if color_obj.fabric_id else None,
    )

    # للحذف أو النقصان: التحقق الإلزامي من المقصوص الفعلي والمصروف الفعلي من دفتر الحركات.
    if delta < 0 or is_delete:
        if actual_cut_kg is None or actual_net_issued_kg is None:
            ledger = get_model_color_fabric_ledger(model, color_obj.pk)
            if actual_cut_kg is None:
                actual_cut_kg = ledger['actual_cut_kg']
            if actual_net_issued_kg is None:
                actual_net_issued_kg = ledger['actual_net_issued_kg']
            has_cutting_spreads = has_cutting_spreads or bool(ledger['has_cutting_spreads'])
        cut_dec = to_dec(actual_cut_kg, Decimal('0'), places=3)
        issued_dec = to_dec(actual_net_issued_kg, Decimal('0'), places=3)
        total_planned_after = (
            to_dec(new_total_planned_for_color, Decimal('0'), places=3)
            if new_total_planned_for_color is not None
            else new_q
        )

        # حارس 1: منع الحذف إن كانت هناك فرشات قص مسجلة على هذا اللون ولن تبقى بنود أخرى للون.
        if is_delete and remaining_color_reqs_count <= 0 and (cut_dec > Decimal('0') or has_cutting_spreads):
            raise ValueError(
                f'لا يمكن حذف لون القماش ({color_label}) لأنه توجد فرشات قص مسجلة عليه بالفعل '
                f'(المقصوص فعلياً: {fmt_dec(cut_dec)} {unit_label}).'
            )

        # حارس 2: منع تقليل الوزن المخطط إلى أقل من المقصوص فعلياً في الفرشات.
        if total_planned_after + Decimal('0.0005') < cut_dec:
            raise ValueError(
                f'لا يمكن تقليل وزن القماش ({color_label}) إلى {fmt_dec(total_planned_after)} {unit_label} '
                f'لأنه تم قص {fmt_dec(cut_dec)} {unit_label} فعلياً في الفرشات.'
            )

        if delta == 0:
            return {
                'txn': None,
                'old_stock': float(old_stock),
                'new_stock': float(old_stock),
                'delta': 0.0,
                'warehouse_stock_delta': Decimal('0.000'),
                'requested_delta_kg': Decimal('0.000'),
                'refund_capped': False,
                'color_label': color_label,
                'unit': unit_label,
            }

        raw_refund = abs(delta).quantize(Decimal('0.001'))
        floor_kg = max(total_planned_after, cut_dec)
        safe_cap = max(Decimal('0.000'), issued_dec - floor_kg).quantize(Decimal('0.001'))
        refund_amt = min(raw_refund, safe_cap).quantize(Decimal('0.001'))
        refund_capped = refund_amt < raw_refund

        if refund_amt > Decimal('0'):
            new_stock = (old_stock + refund_amt).quantize(Decimal('0.001'))
            color_obj.quantity = float(new_stock)
            color_obj.save(update_fields=['quantity'])
            txn_notes = (
                f"إرجاع فرق بعد تعديل وزن القماش في التصميم للموديل {model.model_code} ({part_label}): "
                f"من {fmt_dec(old_q)} إلى {fmt_dec(new_q)} {unit_label} "
                f"(إرجاع {fmt_dec(refund_amt)} {unit_label})"
            )
            if refund_capped:
                txn_notes += f" [سقف آمن حسب المصروف الفعلي {fmt_dec(issued_dec)} {unit_label}]"
            txn = FabricTransaction.objects.create(
                color=color_obj,
                fabric=color_obj.fabric,
                model=model,
                operation='add',
                amount=float(refund_amt),
                model_code_ref=model.model_code,
                notes=txn_notes,
                timestamp=now_str,
                unit_price_snapshot=color_obj.price_per_unit or 0,
                supplier=supplier_obj,
            )
            tl_title = 'تعديل كمية قماش بعد القص (إرجاع فرق)'
            warehouse_stock_delta = refund_amt
        else:
            new_stock = old_stock
            txn = None
            txn_notes = (
                f"تعديل وزن القماش في التصميم للموديل {model.model_code} ({part_label}): "
                f"من {fmt_dec(old_q)} إلى {fmt_dec(new_q)} {unit_label} "
                f"(لم يُسترد رصيد للمخزن لأن المصروف الفعلي {fmt_dec(issued_dec)} {unit_label} أقل أو مساوٍ للحد الآمن)"
            )
            tl_title = 'تعديل كمية قماش بعد القص (دون إرجاع وهمي)'
            warehouse_stock_delta = Decimal('0.000')

        ModelTimeline.objects.create(
            model=model,
            stage=model.status,
            title=tl_title,
            notes=txn_notes,
            user=user_name or 'مسؤول التصميم',
            timestamp_str=now_str,
            details={
                'phase_type': 'post_cutting_fabric_adjustment',
                'fabric_name': fabric_name,
                'color_code': color_code,
                'color_name': color_name,
                'part_name': part_label,
                'old_quantity': float(old_q),
                'new_quantity': float(new_q),
                'delta': float(delta),
                'warehouse_stock_delta': float(warehouse_stock_delta),
                'refund_capped': refund_capped,
                'old_stock': float(old_stock),
                'new_stock': float(new_stock),
                'unit': unit_label,
                'operator_name': user_name or 'مسؤول التصميم',
            },
        )
        return {
            'txn': txn,
            'old_stock': float(old_stock),
            'new_stock': float(new_stock),
            'delta': float(delta),
            'warehouse_stock_delta': warehouse_stock_delta,
            'requested_delta_kg': delta,
            'refund_capped': refund_capped,
            'color_label': color_label,
            'unit': unit_label,
        }

    if delta == 0:
        return None

    # الزيادة أو الإضافة الجديدة (delta > 0): تحقق ذري من كفاية رصيد المخزن ثم صرف تكميلي.
    if old_stock + Decimal('0.0005') < delta:
        raise ValueError(
            f'رصيد القماش ({color_label}) غير كافٍ للصرف التكميلي بعد تعديل التصميم: '
            f'المتاح {fmt_dec(old_stock)} {unit_label}، والمطلوب خصم فرق {fmt_dec(delta)} {unit_label}.'
        )
    new_stock = max(Decimal('0.000'), (old_stock - delta).quantize(Decimal('0.001')))
    color_obj.quantity = float(new_stock)
    color_obj.save(update_fields=['quantity'])
    txn_notes = (
        f"صرف تكميلي بعد تعديل وزن القماش في التصميم للموديل {model.model_code} ({part_label}): "
        f"من {fmt_dec(old_q)} إلى {fmt_dec(new_q)} {unit_label} (+{fmt_dec(delta)} {unit_label})"
    )
    txn = FabricTransaction.objects.create(
        color=color_obj,
        fabric=color_obj.fabric,
        model=model,
        operation='deduct',
        amount=float(delta),
        model_code_ref=model.model_code,
        notes=txn_notes,
        timestamp=now_str,
        unit_price_snapshot=color_obj.price_per_unit or 0,
        supplier=supplier_obj,
    )
    tl_title = 'تعديل كمية قماش بعد القص (صرف فرق)'
    warehouse_stock_delta = (-delta).quantize(Decimal('0.001'))

    ModelTimeline.objects.create(
        model=model,
        stage=model.status,
        title=tl_title,
        notes=txn_notes,
        user=user_name or 'مسؤول التصميم',
        timestamp_str=now_str,
        details={
            'phase_type': 'post_cutting_fabric_adjustment',
            'fabric_name': fabric_name,
            'color_code': color_code,
            'color_name': color_name,
            'part_name': part_label,
            'old_quantity': float(old_q),
            'new_quantity': float(new_q),
            'delta': float(delta),
            'warehouse_stock_delta': float(warehouse_stock_delta),
            'refund_capped': False,
            'old_stock': float(old_stock),
            'new_stock': float(new_stock),
            'unit': unit_label,
            'operator_name': user_name or 'مسؤول التصميم',
        },
    )
    return {
        'txn': txn,
        'old_stock': float(old_stock),
        'new_stock': float(new_stock),
        'delta': float(delta),
        'warehouse_stock_delta': warehouse_stock_delta,
        'requested_delta_kg': delta,
        'refund_capped': False,
        'color_label': color_label,
        'unit': unit_label,
    }


def _apply_post_issue_accessory_stock_delta(
    model,
    acc_item,
    delta_qty,
    acc_label,
    old_qty,
    new_qty,
    reason='تعديل إكسسوارات التصميم بعد الصرف',
    user_name='مسؤول التصميم',
):
    """مزامنة مخزن الإكسسوارات وسجل الحركات والخط الزمني عند تعديل أو حذف إكسسوار مصروف من التصميم.

    يجب استدعاؤها داخل ``transaction.atomic()`` بعد قفل ``acc_item`` بـ ``select_for_update()``.
    - ``delta_qty > 0``: صرف فرق إضافي من المخزن (``deduct``) مع رفض العملية إن لم يكفِ الرصيد.
    - ``delta_qty < 0``: إرجاع فرق للمخزن (``add``).
    جميع الحسابات بدقة 3 أرقام عشرية (``Decimal('0.001')``).
    """
    delta = to_decimal(delta_qty, Decimal('0'), places=3)
    if delta == 0:
        return None

    old_q = to_decimal(old_qty, Decimal('0'), places=3)
    new_q = to_decimal(new_qty, Decimal('0'), places=3)
    old_stock = to_decimal(acc_item.current_stock, Decimal('0'), places=3)
    unit_label = (acc_item.unit or 'قطعة').strip()
    item_name = (acc_label or acc_item.name or acc_item.code or 'إكسسوار').strip()
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    supplier_obj = resolve_supplier_link(
        None,
        getattr(acc_item, 'supplier_id_ref', None),
        getattr(acc_item, 'supplier', None),
    )

    if delta > 0:
        if old_stock + Decimal('0.000001') < delta:
            raise ValueError(
                f'رصيد الإكسسوار ({item_name}) غير كافٍ لتعديل الكمية بعد الصرف: '
                f'المتاح {float(old_stock):g} {unit_label}، والمطلوب خصم فرق {float(delta):g} {unit_label}.'
            )
        new_stock = max(Decimal('0'), (old_stock - delta).quantize(Decimal('0.001')))
        acc_item.current_stock = new_stock
        acc_item.save(update_fields=['current_stock'])
        txn_notes = (
            f"{reason} — موديل {model.model_code} ({item_name}): "
            f"تعديل الكمية من {float(old_q):g} إلى {float(new_q):g} {unit_label} "
            f"(صرف فرق +{float(delta):g} | الرصيد: {float(old_stock):g} → {float(new_stock):g})"
        )
        txn = AccessoryTransaction.objects.create(
            accessory=acc_item,
            accessory_code=acc_item.code or '',
            accessory_name=acc_item.name or item_name,
            operation='deduct',
            amount=delta,
            model=model,
            model_code_ref=model.model_code,
            notes=txn_notes,
            timestamp=now_str,
            unit_price_snapshot=acc_item.price_per_unit or 0,
            supplier=supplier_obj,
        )
        tl_title = 'تعديل إكسسوار مصروف من التصميم (صرف فرق)'
    else:
        refund_amt = abs(delta).quantize(Decimal('0.001'))
        new_stock = (old_stock + refund_amt).quantize(Decimal('0.001'))
        acc_item.current_stock = new_stock
        acc_item.save(update_fields=['current_stock'])
        txn_notes = (
            f"{reason} — موديل {model.model_code} ({item_name}): "
            f"تعديل الكمية من {float(old_q):g} إلى {float(new_q):g} {unit_label} "
            f"(مرتجع للمخزن +{float(refund_amt):g} | الرصيد: {float(old_stock):g} → {float(new_stock):g})"
        )
        txn = AccessoryTransaction.objects.create(
            accessory=acc_item,
            accessory_code=acc_item.code or '',
            accessory_name=acc_item.name or item_name,
            operation='add',
            amount=refund_amt,
            model=model,
            model_code_ref=model.model_code,
            notes=txn_notes,
            timestamp=now_str,
            unit_price_snapshot=acc_item.price_per_unit or 0,
            supplier=supplier_obj,
        )
        tl_title = 'تعديل إكسسوار مصروف من التصميم (مرتجع للمخزن)'

    ModelTimeline.objects.create(
        model=model,
        stage=model.status,
        title=tl_title,
        notes=txn_notes,
        user=user_name or 'مسؤول التصميم',
        timestamp_str=now_str,
        details={
            'phase_type': 'post_issue_accessory_adjustment',
            'accessory_id': get_ext_id(acc_item),
            'accessory_name': item_name,
            'old_quantity': float(old_q),
            'new_quantity': float(new_q),
            'delta': float(delta),
            'old_stock': float(old_stock),
            'new_stock': float(new_stock),
            'unit': unit_label,
            'reason': reason,
            'operator_name': user_name or 'مسؤول التصميم',
        },
    )
    return {
        'txn': txn,
        'old_stock': float(old_stock),
        'new_stock': float(new_stock),
        'delta': float(delta),
        'refunded_qty': float(abs(delta)) if delta < 0 else 0.0,
        'acc_label': item_name,
        'unit': unit_label,
    }


def _archive_soft_deleted_model_code(old_model):
    """عند إعادة استخدام كود موديل محذوف ناعماً، نؤرشف كود القديم ونثبّت علاقة
    حركاته به بدلاً من حذفه نهائياً حتى لا يختلط استهلاكه ولا تقاريره بالموديل الجديد."""
    old_code = (old_model.model_code or '').strip()
    if old_code:
        FabricTransaction.objects.filter(
            model__isnull=True, model_code_ref__iexact=old_code
        ).update(model=old_model)
        AccessoryTransaction.objects.filter(
            model__isnull=True, model_code_ref__iexact=old_code
        ).update(model=old_model)
        PackagingMaterialTransaction.objects.filter(
            model__isnull=True, model_code_ref__iexact=old_code
        ).update(model=old_model)
    base = (old_code or 'DEL')[:75]
    archived = f"{base}__DEL_{old_model.pk}"
    suffix = 1
    while ModelItem.objects.filter(model_code__iexact=archived).exclude(pk=old_model.pk).exists():
        archived = f"{base}__DEL_{old_model.pk}_{suffix}"
        suffix += 1
    old_model.model_code = archived
    old_model._skip_timeline_signal = True
    old_model.save(update_fields=['model_code'])


class FactoryBrandViewSet(BasePermViewSet):
    """
    إدارة المصانع / البراندات (`GET/POST/PATCH/DELETE /api/factories/`)
    مع رفع اللوجو بنفس آلية R2 وتسجيل جميع العمليات في AuditLog.
    """
    queryset = FactoryBrand.objects.all()
    serializer_class = FactoryBrandSerializer
    permission_classes = [CanManageFactories]

    def create(self, request, *args, **kwargs):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            name = str(data.get('name') or '').strip()
            if not name:
                return Response({'detail': 'اسم المصنع / البراند مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
            if FactoryBrand.objects.filter(name__iexact=name).exists():
                return Response({'detail': 'يوجد مصنع / براند مسجل بنفس هذا الاسم بالفعل'}, status=status.HTTP_400_BAD_REQUEST)

            raw_logo = data.get('logo_url')
            if raw_logo is None:
                raw_logo = data.get('logoUrl')
            logo_url = (
                clean_image_value(str(raw_logo).strip(), 'factories', 'شعار المصنع')
                if raw_logo not in (None, '')
                else ''
            )
            subtitle = str(data.get('subtitle') or '').strip()[:160]
            phone = str(data.get('phone') or '').strip()[:60]
            address = str(data.get('address') or '').strip()[:240]
            invoice_note = str(data.get('invoice_note') or '').strip()[:240]
            is_active = parse_bool_flag(data.get('is_active'), default=True)

            obj = FactoryBrand.objects.create(
                client_id=data.get('id') or data.get('client_id'),
                name=name[:150],
                subtitle=subtitle,
                phone=phone,
                address=address,
                invoice_note=invoice_note,
                logo_url=logo_url,
                is_active=is_active,
            )
            self._audit_created_instance = obj
            set_audit_meta(
                request,
                section='المصانع والبراندات',
                action_type='create',
                target_name=obj.name,
                details=f"إنشاء مصنع / براند جديد: {obj.name}",
            )
            return Response(FactoryBrandSerializer(obj).data, status=status.HTTP_201_CREATED)
        except DRFValidationError:
            raise
        except Exception:
            logger.exception(
                'Unexpected error in FactoryBrandViewSet.create (payload=%r)',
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
                    return Response({'detail': 'اسم المصنع / البراند مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
                if FactoryBrand.objects.filter(name__iexact=new_name).exclude(pk=obj.pk).exists():
                    return Response({'detail': 'يوجد مصنع / براند آخر بنفس هذا الاسم بالفعل'}, status=status.HTTP_400_BAD_REQUEST)
                if new_name != obj.name:
                    changes.append({'field': 'name', 'label': 'الاسم', 'old': obj.name, 'new': new_name})
                    obj.name = new_name[:150]

            if 'logo_url' in data or 'logoUrl' in data:
                raw_logo = data.get('logo_url') if 'logo_url' in data else data.get('logoUrl')
                new_logo = (
                    clean_image_value(str(raw_logo).strip(), 'factories', 'شعار المصنع')
                    if raw_logo not in (None, '')
                    else ''
                )
                if new_logo != (obj.logo_url or ''):
                    changes.append({
                        'field': 'logo_url',
                        'label': 'شعار المصنع',
                        'old': 'موجود' if obj.logo_url else '—',
                        'new': 'محدّث' if new_logo else 'محذوف',
                    })
                    obj.logo_url = new_logo

            for field_key, label, max_len in (
                ('subtitle', 'الوصف المختصر', 160),
                ('phone', 'رقم الهاتف', 60),
                ('address', 'العنوان', 240),
                ('invoice_note', 'ملاحظة الفواتير', 240),
            ):
                if field_key in data and data.get(field_key) is not None:
                    new_val = str(data.get(field_key) or '').strip()[:max_len]
                    old_val = (getattr(obj, field_key, '') or '').strip()
                    if new_val != old_val:
                        changes.append({'field': field_key, 'label': label, 'old': old_val or '—', 'new': new_val or '—'})
                        setattr(obj, field_key, new_val)

            if 'is_active' in data:
                new_active = parse_bool_flag(data.get('is_active'), default=bool(obj.is_active))
                if new_active != bool(obj.is_active):
                    changes.append({
                        'field': 'is_active',
                        'label': 'الحالة',
                        'old': 'نشط' if obj.is_active else 'معطّل',
                        'new': 'نشط' if new_active else 'معطّل',
                    })
                    obj.is_active = new_active

            obj.save()
            set_audit_meta(
                request,
                section='المصانع والبراندات',
                action_type='update',
                target_name=obj.name,
                details=f"تعديل بيانات المصنع / البراند: {obj.name}",
                changes=changes,
            )
            return Response(FactoryBrandSerializer(obj).data)
        except DRFValidationError:
            raise
        except Exception:
            logger.exception(
                'Unexpected error in FactoryBrandViewSet.update (kwargs=%r, payload=%r)',
                kwargs,
                getattr(request, 'data', None),
            )
            raise

    def destroy(self, request, *args, **kwargs):
        try:
            obj = self.get_object()
            name = obj.name
            set_audit_meta(
                request,
                section='المصانع والبراندات',
                action_type='delete',
                target_name=name,
                details=f"حذف المصنع / البراند: {name}",
            )
            obj.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        except Exception:
            logger.exception(
                'Unexpected error in FactoryBrandViewSet.destroy (kwargs=%r)',
                kwargs,
            )
            raise


class ModelItemViewSet(BasePermViewSet):
    queryset = ModelItem.objects.filter(is_deleted=False).select_related('factory').prefetch_related(
        'timeline', 'accessories', 'requirements', 'requirements__color',
        'fabric_dispositions__fabric_color',
        'routing_groups', 'routing_pieces', 'routing_pieces__steps',
        'cutting_records', 'qc_records', 'dispatches', 'sewing_dispatches',
    )
    serializer_class = ModelItemSerializer

    # أقسام يُسمح لها بقراءة الموديلات (كل قسم تشغيلي يعرض الموديلات في واجهته).
    MODEL_READ_SECTIONS = (
        'design', 'cutting', 'printing', 'qc', 'sewing',
        'assembly_packaging', 'tracking', 'production_wh',
    )
    # كل @action مرتبط بالقسم الذي ينفّذه فعلياً في الواجهة.
    MODEL_ACTION_SECTIONS = {
        'update_plan': 'design',
        'issue_fabric_to_cutting': 'design',
        'return_fabric_to_warehouse': 'cutting',
        'close_fabric_surplus': 'cutting',
        'delete_fabric_surplus_disposition': 'cutting',
        'finish_cutting': 'cutting',
        'record_qc_count': 'qc',
        'finish_qc_approval': 'qc',
        'finish_qc_to_production': 'qc',
        'dispatch_to_sewing': 'sewing',
        'finish_sewing': 'sewing',
        'receive_from_print': 'printing',
        'packaging_requirement': 'assembly_packaging',
        'set_packaging_step': 'assembly_packaging',
        'start_finishing': 'assembly_packaging',
        'receive_finishing': 'assembly_packaging',
        'skip_finishing': 'assembly_packaging',
        'start_ironing': 'assembly_packaging',
        'receive_ironing': 'assembly_packaging',
        'skip_ironing': 'assembly_packaging',
        'start_assembly_stage': 'assembly_packaging',
        'receive_assembly_stage': 'assembly_packaging',
        'part_stages': 'assembly_packaging',
        'duplicate': 'design',
        'routing': 'design',
        'routing_conversion_preview': 'design',
        'convert_to_dynamic_routing': 'design',
        'create': 'design',
        'destroy': 'design',
    }
    MODEL_WRITE_PERMS = (
        'design_edit', 'cutting_edit', 'printing_edit', 'qc_edit',
        'sewing_edit', 'assembly_packaging_edit',
    )

    def _section_allowed(self, profile, section, require_edit: bool = False) -> bool:
        perm_field = HasDynamicSectionPermission.section_perm_map.get(section)
        if not perm_field:
            return False
        edit_field = perm_field.replace('_view', '_edit')
        if require_edit:
            return profile.has_perm(edit_field)
        return profile.has_perm(perm_field) or profile.has_perm(edit_field)

    def initial(self, request, *args, **kwargs):
        """يمنع الوصول الكامل للموديلات لمن لا يملك أي قسم تشغيلي، ويمنع تنفيذ
        إجراءات قسم آخر (مثلاً: مندوب المكن لا يستطيع إنشاء موديل أو حذفه)."""
        super().initial(request, *args, **kwargs)
        profile = getattr(request, 'user_profile', None)
        if is_sudo_account(profile):
            return
        if profile is None:
            raise PermissionDenied('مطلوب تسجيل الدخول')

        action_name = getattr(self, 'action', None)
        # صلاحية مستقلة لصفحة سجل المراحل والتراجع (History / Undo):
        # محصورة بصلاحية model_stage_rollback (أو sudo) فقط.
        if action_name in ('rollback_preview', 'rollback_stage'):
            if not can_rollback_model_stage(profile):
                raise PermissionDenied('ليس لديك صلاحية التراجع عن مراحل الموديلات (History / Undo)')
            return

        # ملاحظات وتايم لاين الموديل (Odoo Chatter): متاحة للقراءة والكتابة لأي مستخدم مخوّل برؤية الموديلات.
        if action_name == 'chatter':
            if not (
                can_rollback_model_stage(profile)
                or can_access_dozens_packing(profile)
                or can_access_finished_goods_warehouse(profile)
                or any(self._section_allowed(profile, s) for s in self.MODEL_READ_SECTIONS)
            ):
                raise PermissionDenied('ليس لديك صلاحية الوصول إلى ملاحظات الموديل')
            return

        if request.method in permissions.SAFE_METHODS:
            if not (
                can_rollback_model_stage(profile)
                or can_access_dozens_packing(profile)
                or can_access_finished_goods_warehouse(profile)
                or any(self._section_allowed(profile, s) for s in self.MODEL_READ_SECTIONS)
            ):
                raise PermissionDenied('ليس لديك صلاحية عرض الموديلات')
            return
        # إرجاع فائض القماش للمخزن وإقفال متبقي القص متاح لقسم القص أو لمخزن القماش (تعديل) أو الإدارة.
        if action_name in ('return_fabric_to_warehouse', 'close_fabric_surplus') and (
            profile.has_perm('fabric_warehouse_edit') or profile.has_perm('manage_permissions')
        ):
            return
        # حذف / إلغاء إقفال متبقي القص محصور في تعديل القص أو manage_permissions أو Sudo.
        if action_name == 'delete_fabric_surplus_disposition':
            if profile.has_perm('cutting_edit') or profile.has_perm('manage_permissions'):
                return
            raise PermissionDenied('ليس لديك صلاحية إلغاء إقفال متبقي قماش القص')
        # صرف وتسليم إكسسوارات الموديل محصور في صلاحية تعديل مخزن الإكسسوارات فقط.
        if action_name == 'issue_accessories' and profile.has_perm('accessories_warehouse_edit'):
            return
        if action_name == 'issue_accessories':
            raise PermissionDenied('صرف الإكسسوارات مخصص لصلاحية مخزن الإكسسوارات فقط')
        # تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready / manage_permissions / Sudo).
        if action_name == 'toggle_accessories_ready':
            if not can_confirm_accessories_ready(profile):
                raise PermissionDenied('ليس لديك صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready)')
            return
        # فحص واسترداد أرصدة الموديلات المحذوفة متاح لحساب sudo أو مدير النظام أو من يملك صلاحية تصحيح رقابة الخامات.
        if action_name == 'refund_deleted_inventory' and (
            profile.has_perm('manage_permissions') or can_resolve_material_anomalies(profile)
        ):
            return
        section = self.MODEL_ACTION_SECTIONS.get(action_name)
        if section:
            require_edit = (
                request.method not in permissions.SAFE_METHODS
                and action_name != 'routing_conversion_preview'
            )
            if not self._section_allowed(profile, section, require_edit=require_edit):
                raise PermissionDenied('ليس لديك صلاحية تنفيذ هذا الإجراء في هذا القسم')
            return

        # update / add_timeline / أي إجراء غير مصنّف: يتطلب صلاحية تعديل تشغيلية عامة.
        if not any(profile.has_perm(perm) for perm in self.MODEL_WRITE_PERMS):
            raise PermissionDenied('ليس لديك صلاحية تعديل الموديلات')

    def create(self, request, *args, **kwargs):
        data = request.data
        clean_code = (data.get('model_code') or data.get('modelCode') or '').strip().upper()
        if not clean_code:
            return Response({'detail': 'كود الموديل مطلوب'}, status=status.HTTP_400_BAD_REQUEST)

        existing = ModelItem.objects.filter(model_code__iexact=clean_code).first()
        if existing and not existing.is_deleted:
            return Response({'detail': 'كود الموديل مستخدم بالفعل!'}, status=status.HTTP_400_BAD_REQUEST)
        elif existing and existing.is_deleted:
            _archive_soft_deleted_model_code(existing)

        profile = getattr(request, 'user_profile', None)
        can_design_notes = True if not profile else profile.has_perm('can_add_design_notes')

        try:
            raw_target = data.get('target_cut_quantity')
            if raw_target in (None, ''):
                raw_target = data.get('targetCutQuantity')
            target_qty = int(parse_finite_float(raw_target, 'العدد المستهدف للقص', default=100, minimum=0))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        raw_routing_payload = data.get('routing_payload')
        if raw_routing_payload is None:
            raw_routing_payload = data.get('routingPayload')
        routing_mode_req = str(data.get('routing_mode') or data.get('routingMode') or '').strip().lower()
        has_routing_payload = raw_routing_payload not in (None, '', {})
        if routing_mode_req == 'custom' and not has_routing_payload:
            return Response(
                {'detail': 'مطلوب تحديد قطع وخط سير الموديل عند إنشاء موديل بنظام خط السير المخصص.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        compiled_routing = None
        if has_routing_payload:
            try:
                compiled_routing = validate_and_compile_routing_payload(raw_routing_payload)
            except RoutingValidationError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            if routing_mode_req == 'custom' and len(compiled_routing.get('groups') or []) == 0:
                return Response(
                    {'detail': 'يجب تحديد مجموعة واحدة وقطعة واحدة على الأقل في خط سير الموديل.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        explicit_comp = data.get('garment_composition')
        if explicit_comp in (None, ''):
            explicit_comp = data.get('garmentComposition')
        if has_routing_payload and not explicit_comp:
            garment_composition, garment_parts = derive_part_composition_from_routing_payload(raw_routing_payload)
        else:
            garment_composition = explicit_comp or DEFAULT_GARMENT_COMPOSITION
            if garment_composition not in COMPOSITION_TO_PARTS:
                garment_composition = DEFAULT_GARMENT_COMPOSITION
            garment_parts = list(COMPOSITION_TO_PARTS[garment_composition])

        design_notes = (data.get('design_notes') or data.get('designNotes') or '') if can_design_notes else ''
        notes_shirt = (data.get('notes_shirt') or data.get('notesShirt') or '') if can_design_notes else ''
        notes_pants = (data.get('notes_pants') or data.get('notesPants') or '') if can_design_notes else ''
        notes_jacket = (data.get('notes_jacket') or data.get('notesJacket') or '') if can_design_notes else ''
        user_name = data.get('user_name') or (profile.real_name if profile else 'مسؤول التصميم')

        raw_factory = data.get('factory')
        if raw_factory in (None, ''):
            raw_factory = data.get('factory_id')
        if raw_factory in (None, ''):
            raw_factory = data.get('factoryId')
        factory_obj = None
        if raw_factory not in (None, ''):
            factory_obj = resolve_by_id(FactoryBrand, raw_factory)
            if factory_obj is None:
                return Response({'detail': 'المصنع / البراند المحدد غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            model = ModelItem(
                client_id=data.get('id') or data.get('client_id'),
                model_code=clean_code,
                model_type=data.get('model_type') or data.get('modelType') or 'أولادي',
                factory=factory_obj,
                size_category_id=data.get('size_category_id') or data.get('sizeCategoryId') or '',
                image=clean_image_value(
                    data.get('image') or data.get('imageUrl') or '',
                    'models',
                    'صورة الموديل',
                ),
                status=data.get('status') or 'مرحلة التصميم',
                target_cut_quantity=target_qty,
                design_notes=design_notes,
                notes_shirt=notes_shirt,
                notes_pants=notes_pants,
                notes_jacket=notes_jacket,
                garment_composition=garment_composition,
                garment_parts=garment_parts,
            )
            model._skip_timeline_signal = True
            model.save()

            routing_summary_meta = None
            if has_routing_payload:
                routing_summary_meta = save_model_routing(model, raw_routing_payload)

            tl_notes = f"تم إنشاء الموديل بالعدد المستهدف للقص: {target_qty} قطعة"
            if routing_summary_meta:
                tl_notes += (
                    f" | خط سير مخصص ({routing_summary_meta['pieces_count']} قطعة، "
                    f"{routing_summary_meta['groups_count']} مجموعة، {routing_summary_meta['total_steps']} خطوة)"
                )
            if design_notes:
                tl_notes += f" | ملاحظات التصميم: {design_notes}"

            ModelTimeline.objects.create(
                model=model,
                stage='مرحلة التصميم',
                title='إنشاء الموديل الجديد',
                notes=tl_notes,
                user=user_name,
                timestamp_str=timezone.now().strftime('%Y-%m-%d %H:%M'),
                details={
                    'phase_type': 'design',
                    'model_code': clean_code,
                    'model_type': model.model_type,
                    'target_cut_quantity': target_qty,
                    'routing_mode': model.routing_mode,
                    'design_notes': design_notes,
                    'notes_shirt': notes_shirt,
                    'notes_pants': notes_pants,
                    'notes_jacket': notes_jacket,
                    'operator_name': user_name,
                    'worker_notes': design_notes or notes_shirt or notes_pants or notes_jacket,
                }
            )
        self._audit_created_instance = model
        model = (
            ModelItem.objects.select_related('factory')
            .prefetch_related(
                'timeline', 'accessories', 'requirements', 'requirements__color',
                'routing_groups', 'routing_pieces', 'routing_pieces__steps',
            )
            .get(pk=model.pk)
        )
        return Response(ModelItemSerializer(model, context={'request': request}).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        model = self.get_object()
        data = request.data
        profile = getattr(request, 'user_profile', None)
        is_sudo = is_sudo_account(profile)
        can_design = is_sudo or (profile is not None and profile.has_perm('design_edit'))
        can_design_notes = is_sudo or (profile is not None and profile.has_perm('can_add_design_notes'))
        can_cut = is_sudo or (profile is not None and profile.has_perm('cutting_edit'))

        # التعديل المباشر مخصص لبيانات التصميم فقط؛ باقي المراحل تُحدَّث عبر
        # إجراءات القسم المخصصة (finish_cutting / record_qc_count / ...).
        allowed_fields = set()
        if can_design:
            allowed_fields.update({
                'model_type', 'size_category_id', 'main_marker_url', 'print_marker_url',
                'target_cut_quantity', 'image', 'garment_composition', 'garmentComposition',
                'model_code', 'modelCode', 'factory', 'factory_id', 'factoryId',
            })
        if can_design_notes:
            allowed_fields.update({'design_notes', 'notes_shirt', 'notes_pants', 'notes_jacket', 'target_cut_quantity'})
        if can_cut:
            allowed_fields.add('actual_cut_count')

        if not allowed_fields:
            raise PermissionDenied('ليس لديك صلاحية تعديل بيانات الموديل')

        forbidden = [key for key in data.keys() if key not in allowed_fields]
        if forbidden:
            raise PermissionDenied(
                'لا يمكن تعديل الحقول التالية من هذه الشاشة: ' + ', '.join(sorted(forbidden))
            )

        # تعديل كود الموديل: تنظيفه، منع التكرار مع الموديلات النشطة، ومزامنة
        # حركات المخزن المرتبطة بالكود القديم حتى لا تفقد ارتباطها بالموديل.
        if 'model_code' in data or 'modelCode' in data:
            clean_code = str(data.get('model_code') or data.get('modelCode') or '').strip().upper()
            if not clean_code:
                return Response(
                    {'detail': 'كود الموديل مطلوب ولا يمكن أن يكون فارغاً'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if len(clean_code) > 100:
                return Response(
                    {'detail': 'كود الموديل يجب ألا يتجاوز 100 حرف'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if ModelItem.objects.filter(
                model_code__iexact=clean_code, is_deleted=False
            ).exclude(pk=model.pk).exists():
                return Response(
                    {'detail': 'كود الموديل مستخدم بالفعل لموديل آخر!'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # تعارض محتمل مع موديل محذوف مؤقتاً يحمل نفس الكود (unique constraint):
            # نؤرشف كود الموديل المحذوف ونحافظ على ارتباط حركاته القديمة به حتى لا تختلط بالموديل الجديد.
            soft_deleted_collision = ModelItem.objects.filter(
                model_code__iexact=clean_code, is_deleted=True
            ).exclude(pk=model.pk).first()
            if soft_deleted_collision:
                _archive_soft_deleted_model_code(soft_deleted_collision)
            if clean_code != model.model_code:
                old_code = model.model_code
                txn_q = models.Q(model=model) | models.Q(model__isnull=True, model_code_ref__iexact=old_code)
                FabricTransaction.objects.filter(txn_q).update(
                    model=model,
                    model_code_ref=clean_code,
                )
                AccessoryTransaction.objects.filter(txn_q).update(
                    model=model,
                    model_code_ref=clean_code,
                )
                PackagingMaterialTransaction.objects.filter(txn_q).update(
                    model=model,
                    model_code_ref=clean_code,
                )
                Accessory.objects.filter(custom_model_code__iexact=old_code).update(
                    custom_model_code=clean_code
                )
                PurchaseRequest.objects.filter(
                    models.Q(model=model) | models.Q(model__isnull=True, model_code_text__iexact=old_code)
                ).update(
                    model_code_text=clean_code
                )
                model.model_code = clean_code

        for field in [
            'model_type', 'size_category_id', 'main_marker_url', 'print_marker_url',
        ]:
            if field in data:
                setattr(model, field, data[field])

        if 'factory' in data or 'factory_id' in data or 'factoryId' in data:
            raw_factory = data.get('factory') if 'factory' in data else (
                data.get('factory_id') if 'factory_id' in data else data.get('factoryId')
            )
            if raw_factory in (None, ''):
                model.factory = None
            else:
                factory_obj = resolve_by_id(FactoryBrand, raw_factory)
                if factory_obj is None:
                    return Response({'detail': 'المصنع / البراند المحدد غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
                model.factory = factory_obj

        if 'target_cut_quantity' in data:
            try:
                model.target_cut_quantity = int(
                    parse_finite_float(data['target_cut_quantity'], 'العدد المستهدف للقص', default=0, minimum=0)
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if 'image' in data:
            model.image = clean_image_value(data.get('image') or '', 'models', 'صورة الموديل')

        for note_field in ['design_notes', 'notes_shirt', 'notes_pants', 'notes_jacket']:
            if note_field in data:
                setattr(model, note_field, data[note_field])

        composition_value = data.get('garment_composition', data.get('garmentComposition'))
        if composition_value in COMPOSITION_TO_PARTS:
            model.garment_composition = composition_value
            model.garment_parts = list(COMPOSITION_TO_PARTS[composition_value])

        if 'actual_cut_count' in data:
            try:
                model.total_cut_pieces = int(
                    parse_finite_float(data['actual_cut_count'], 'إجمالي المقصوص الفعلي', default=0, minimum=0)
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model._skip_timeline_signal = True
        model.save()
        if 'garment_parts' in data or 'garment_composition' in data or 'garmentComposition' in data:
            recompute_model_part_totals(model)
        sync_reserved_quantities()
        return Response(ModelItemSerializer(model, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        """حذف الموديل (حذف منطقي) مع حارس تأكيد لما بعد القص واسترداد ما صُرف فعلياً."""
        model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        data = getattr(request, 'data', {}) or {}
        has_entered_cutting = (
            (model.status not in ('مرحلة التصميم', 'تصميم'))
            or model.cutting_records.exists()
        )
        confirm_override = (
            str(request.query_params.get('confirm_post_cutting') or '').strip().lower() in ('1', 'true', 'yes')
            or bool(data.get('confirm_post_cutting'))
            or bool(data.get('force'))
        )
        if has_entered_cutting and not confirm_override:
            return Response(
                {
                    'detail': (
                        f'تحذير: الموديل ({model.model_code}) دخل أو تجاوز مرحلة القص بالفعل '
                        f'(الحالة الحالية: {model.status}). يتطلب حذفه تأكيداً صريحاً.'
                    ),
                    'requires_post_cutting_confirmation': True,
                    'model_status': model.status,
                },
                status=status.HTTP_409_CONFLICT,
            )
        user_name = (
            (data.get('user_name') or '').strip()
            or (getattr(profile, 'real_name', '') if profile else '')
            or 'مسؤول التصميم'
        )
        with transaction.atomic():
            if not model.is_deleted:
                model.is_deleted = True
                model._skip_timeline_signal = True
                model.save()
                refund_summary = refund_model_consumed_inventory(model, user_name)
            else:
                refund_summary = {
                    'model_code': model.model_code,
                    'fabric_colors_count': 0,
                    'fabric_total_quantity': 0,
                    'fabric_details': [],
                    'accessories_count': 0,
                    'accessories_total_quantity': 0,
                    'accessory_details': [],
                }
            sync_reserved_quantities()
        return Response({'status': 'deleted', 'refund_summary': refund_summary})

    @action(detail=False, methods=['post'])
    def refund_deleted_inventory(self, request):
        """فحص واسترداد أرصدة الموديلات المحذوفة سابقاً دفعة واحدة (sudo / manage_permissions).

        العملية آمنة تماماً وقابلة للتكرار: لكل موديل محذوف يُحسب الصافي المنصرف
        فعلياً (deduct - add) لكل لون قماش وكل إكسسوار، ولا يُضاف للمخزن إلا ما
        لم يُعَد مسبقاً. تُرجع تقريراً مفصلاً بالكميات التي عادت لكل موديل.
        """
        profile = getattr(request, 'user_profile', None)
        if not is_sudo_account(profile) and (
            profile is None
            or not (profile.has_perm('manage_permissions') or can_resolve_material_anomalies(profile))
        ):
            raise PermissionDenied('هذا الإجراء متاح لحساب sudo أو مدير النظام أو مخوّلي رقابة الخامات فقط')

        data = request.data or {}
        user_name = (
            (data.get('user_name') or '').strip()
            or (getattr(profile, 'real_name', '') if profile else '')
            or 'مدير النظام'
        )

        refunded_models = []
        with transaction.atomic():
            deleted_models = list(
                ModelItem.objects.filter(is_deleted=True).order_by('model_code')
            )
            for model in deleted_models:
                summary = refund_model_consumed_inventory(model, user_name)
                if not (
                    summary['fabric_colors_count']
                    or summary['accessories_count']
                    or summary.get('packaging_materials_count', 0)
                ):
                    continue
                refunded_models.append({
                    'model_id': get_ext_id(model),
                    'model_code': summary['model_code'],
                    'fabric_colors_count': summary['fabric_colors_count'],
                    'fabric_total_quantity': summary['fabric_total_quantity'],
                    'fabric_details': summary['fabric_details'],
                    'accessories_count': summary['accessories_count'],
                    'accessories_total_quantity': summary['accessories_total_quantity'],
                    'accessory_details': summary['accessory_details'],
                    'packaging_materials_count': summary.get('packaging_materials_count', 0),
                    'packaging_total_quantity': summary.get('packaging_total_quantity', 0),
                    'packaging_details': summary.get('packaging_details', []),
                })
            sync_reserved_quantities()

        total_fab_qty = float(
            sum((to_dec(m['fabric_total_quantity'], Decimal('0'), places=3) for m in refunded_models), Decimal('0'))
            .quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
        )
        total_acc_qty = float(
            sum((to_dec(m['accessories_total_quantity'], Decimal('0'), places=3) for m in refunded_models), Decimal('0'))
            .quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
        )
        total_pack_qty = float(
            sum((to_dec(m.get('packaging_total_quantity', 0), Decimal('0'), places=3) for m in refunded_models), Decimal('0'))
            .quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
        )
        set_audit_meta(
            request,
            section='الإعدادات',
            action_type='transaction',
            target_name='الموديلات المحذوفة',
            details=(
                f"فحص واسترداد أرصدة الموديلات المحذوفة: تم استرداد {len(refunded_models)} موديل "
                f"(قماش: {total_fab_qty:g}، إكسسوارات: {total_acc_qty:g}، خامات تغليف: {total_pack_qty:g})"
            ),
            changes=[
                {'field': 'refunded_models', 'label': 'الموديلات المستردة', 'old': '0', 'new': str(len(refunded_models))},
                {'field': 'fabric_quantity', 'label': 'كمية القماش المستردة', 'old': '0', 'new': f'{total_fab_qty:g}'},
                {'field': 'accessories_quantity', 'label': 'كمية الإكسسوارات المستردة', 'old': '0', 'new': f'{total_acc_qty:g}'},
                {'field': 'packaging_quantity', 'label': 'كمية خامات التغليف المستردة', 'old': '0', 'new': f'{total_pack_qty:g}'},
            ],
        )

        return Response({
            'status': 'ok',
            'total_deleted_models': len(deleted_models),
            'total_models_refunded': len(refunded_models),
            'total_fabric_quantity': total_fab_qty,
            'total_accessories_quantity': total_acc_qty,
            'total_packaging_quantity': total_pack_qty,
            'refunded_models': refunded_models,
        })

    @action(detail=True, methods=['post'])
    def update_plan(self, request, pk=None):
        target_model = self.get_object()
        data = request.data
        profile = getattr(request, 'user_profile', None)
        can_design_notes = True if not profile else profile.has_perm('can_add_design_notes')
        user_name = (
            (data.get('user_name') or '').strip()
            or (getattr(profile, 'real_name', '') if profile else '')
            or 'مسؤول التصميم'
        )

        req_quantities = data.get('reqQuantities') or {}
        acc_quantities = data.get('accQuantities') or {}

        plan_changes = []
        stock_adjusted = False
        post_issue_fabric_edited = False
        pending_anomalies = []
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
                is_post_cutting = (model.status not in DESIGN_STAGES) or model.cutting_records.exists()

                locked_reqs = list(
                    ModelRequirement.objects.select_for_update(of=('self',))
                    .filter(model=model)
                    .order_by('pk')
                )
                req_by_pk = {r.pk: r for r in locked_reqs}
                req_by_cid = {r.client_id: r for r in locked_reqs if r.client_id}

                parsed_req_updates = []
                new_planned_by_req_pk = {
                    r.pk: to_dec(r.planned_quantity, Decimal('0'), places=3) for r in locked_reqs
                }
                for req_id, qty in req_quantities.items():
                    s_id = str(req_id or '').strip()
                    req_obj = req_by_cid.get(s_id)
                    if req_obj is None and s_id.isdigit():
                        req_obj = req_by_pk.get(int(s_id))
                    if req_obj is None:
                        continue
                    old_q = to_dec(req_obj.planned_quantity, Decimal('0'), places=3)
                    new_q = to_dec(
                        parse_finite_float(qty, 'كمية القماش', default=0.0, minimum=0.0),
                        Decimal('0'),
                        places=3,
                    )
                    new_planned_by_req_pk[req_obj.pk] = new_q
                    if old_q != new_q:
                        parsed_req_updates.append((req_obj, old_q, new_q))

                if parsed_req_updates:
                    final_planned_by_color = defaultdict(lambda: Decimal('0.000'))
                    for r in locked_reqs:
                        if r.color_id:
                            final_planned_by_color[r.color_id] = (
                                final_planned_by_color[r.color_id] + new_planned_by_req_pk[r.pk]
                            ).quantize(Decimal('0.001'))

                    locked_colors = {}
                    ledger_map = {}
                    running_issued = {}
                    if is_post_cutting:
                        touched_color_pks = sorted(
                            {r.color_id for (r, _oq, _nq) in parsed_req_updates if r.color_id}
                        )
                        if touched_color_pks:
                            locked_colors = {
                                c.pk: c
                                for c in FabricColor.objects.select_for_update(of=('self',))
                                .select_related('fabric')
                                .filter(pk__in=touched_color_pks)
                                .order_by('pk')
                            }
                            ledger_map = compute_fabric_ledger_for_models(
                                [model.pk], models_by_id={model.pk: model}
                            )
                            for cpk in touched_color_pks:
                                entry = ledger_map.get((model.pk, cpk))
                                running_issued[cpk] = (
                                    entry['actual_net_issued_kg'] if entry else Decimal('0.000')
                                )

                    for req_obj, old_q, new_q in parsed_req_updates:
                        adj = None
                        locked_color = locked_colors.get(req_obj.color_id) if is_post_cutting else None
                        if is_post_cutting and locked_color is not None:
                            post_issue_fabric_edited = True
                            entry = ledger_map.get((model.pk, locked_color.pk))
                            adj = _apply_post_cutting_requirement_stock_delta(
                                model=model,
                                color_obj=locked_color,
                                delta_qty=new_q - old_q,
                                part_name=req_obj.part_name,
                                old_qty=old_q,
                                new_qty=new_q,
                                user_name=user_name,
                                new_total_planned_for_color=final_planned_by_color[locked_color.pk],
                                actual_cut_kg=entry['actual_cut_kg'] if entry else Decimal('0.000'),
                                actual_net_issued_kg=running_issued.get(locked_color.pk, Decimal('0.000')),
                                has_cutting_spreads=bool(entry['has_cutting_spreads']) if entry else False,
                            )
                            if adj:
                                wh_delta = adj['warehouse_stock_delta']
                                running_issued[locked_color.pk] = max(
                                    Decimal('0.000'),
                                    (running_issued.get(locked_color.pk, Decimal('0.000')) - wh_delta).quantize(
                                        Decimal('0.001')
                                    ),
                                )
                                if wh_delta != Decimal('0'):
                                    stock_adjusted = True
                                    plan_changes.append({
                                        'field': f'stock_{locked_color.pk}',
                                        'label': f"رصيد المخزن ({adj['color_label']})",
                                        'old': f"{fmt_dec(adj['old_stock'])} {adj['unit']}",
                                        'new': f"{fmt_dec(adj['new_stock'])} {adj['unit']}",
                                    })
                        req_obj.planned_quantity = float(new_q)
                        req_obj.save(update_fields=['planned_quantity'])
                        if is_post_cutting:
                            fab_name = getattr(locked_color.fabric, 'name', '') if locked_color and locked_color.fabric_id else ''
                            col_name = getattr(locked_color, 'color_name', '') if locked_color else ''
                            col_code = getattr(locked_color, 'color_code', '') if locked_color else ''
                            unit_lbl = adj['unit'] if adj else (getattr(locked_color.fabric, 'unit', 'كجم') if locked_color and locked_color.fabric_id else 'كجم')
                            old_stk = adj['old_stock'] if adj else (float(to_dec(locked_color.quantity, Decimal('0'), places=3)) if locked_color else 0.0)
                            new_stk = adj['new_stock'] if adj else old_stk
                            wh_delta = adj['warehouse_stock_delta'] if adj else Decimal('0.000')
                            color_lbl = adj['color_label'] if adj else (f"{fab_name} - {col_code or col_name}".strip(' -') or (req_obj.part_name or 'قماش'))
                            pending_anomalies.append({
                                'anomaly_type': 'post_cutting_fabric_edit',
                                'severity': 'critical' if abs(new_q - old_q) >= Decimal('10') else 'high',
                                'model_item': model,
                                'material_type': 'fabric',
                                'material_id_snapshot': str(req_obj.color_id or req_obj.pk),
                                'material_name_snapshot': color_lbl,
                                'before_payload': {
                                    'target_kind': 'model_requirement',
                                    'action': 'update',
                                    'requirement_id': req_obj.pk,
                                    'color_id': req_obj.color_id,
                                    'fabric_color_id': req_obj.color_id,
                                    'fabric_color_label': color_lbl,
                                    'color_code': col_code,
                                    'color_name': col_name,
                                    'fabric_name': fab_name,
                                    'part_name': req_obj.part_name or '',
                                    'weight_kg': float(old_q),
                                    'before_kg': float(old_q),
                                    'unit': unit_lbl,
                                    'warehouse_stock': old_stk,
                                },
                                'after_payload': {
                                    'target_kind': 'model_requirement',
                                    'action': 'update',
                                    'requirement_id': req_obj.pk,
                                    'color_id': req_obj.color_id,
                                    'fabric_color_id': req_obj.color_id,
                                    'fabric_color_label': color_lbl,
                                    'color_code': col_code,
                                    'color_name': col_name,
                                    'fabric_name': fab_name,
                                    'part_name': req_obj.part_name or '',
                                    'weight_kg': float(new_q),
                                    'before_kg': float(old_q),
                                    'after_kg': float(new_q),
                                    'stock_delta_applied': True,
                                    'stock_delta_kg': float(wh_delta),
                                    'requested_delta_kg': float(new_q - old_q),
                                    'refund_capped': bool(adj.get('refund_capped')) if adj else False,
                                    'unit': unit_lbl,
                                    'warehouse_stock': new_stk,
                                },
                                'stock_delta': wh_delta,
                            })
                        plan_changes.append({
                            'field': f'req_{req_obj.pk}',
                            'label': f'كمية قماش ({req_obj.part_name or "متطلب"})',
                            'old': fmt_dec(old_q),
                            'new': fmt_dec(new_q),
                        })

                acc_stock_adjusted = False
                for acc_id, qty in acc_quantities.items():
                    acc_obj = resolve_by_id(ModelAccessory, acc_id)
                    if acc_obj and acc_obj.model_id == model.id:
                        acc_obj = ModelAccessory.objects.select_for_update(of=('self',)).get(pk=acc_obj.pk)
                        parsed_new_f = parse_finite_float(qty, 'كمية الإكسسوار', default=0.0, minimum=0.0)
                        new_q_dec = to_decimal(parsed_new_f, Decimal('0'), places=3)
                        if acc_obj.is_issued:
                            old_q_dec = to_decimal(
                                acc_obj.issued_quantity if acc_obj.issued_quantity is not None else acc_obj.planned_quantity,
                                Decimal('0'),
                                places=3,
                            )
                            if old_q_dec != new_q_dec:
                                adj = None
                                acc_wh = resolve_by_id(Accessory, acc_obj.accessory_id_ref) if acc_obj.accessory_id_ref else None
                                if acc_wh is not None:
                                    locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=acc_wh.pk)
                                    adj = _apply_post_issue_accessory_stock_delta(
                                        model=model,
                                        acc_item=locked_acc,
                                        delta_qty=new_q_dec - old_q_dec,
                                        acc_label=acc_obj.accessory_name or locked_acc.name,
                                        old_qty=old_q_dec,
                                        new_qty=new_q_dec,
                                        reason='تعديل إكسسوارات التصميم بعد الصرف',
                                        user_name=user_name,
                                    )
                                    if adj:
                                        acc_stock_adjusted = True
                                        plan_changes.append({
                                            'field': f'acc_stock_{locked_acc.pk}',
                                            'label': f"رصيد المخزن ({adj['acc_label']})",
                                            'old': f"{adj['old_stock']:g} {adj['unit']}",
                                            'new': f"{adj['new_stock']:g} {adj['unit']}",
                                        })
                                acc_obj.planned_quantity = new_q_dec
                                acc_obj.issued_quantity = new_q_dec
                                if new_q_dec <= 0:
                                    acc_obj.is_issued = False
                                    acc_obj.issued_quantity = Decimal('0')
                                acc_obj.save(update_fields=['planned_quantity', 'issued_quantity', 'is_issued'])
                                old_stk = adj['old_stock'] if adj else 0.0
                                new_stk = adj['new_stock'] if adj else 0.0
                                unit_lbl = adj['unit'] if adj else (acc_obj.unit or 'قطعة')
                                pending_anomalies.append({
                                    'anomaly_type': 'post_issue_accessory_edit',
                                    'severity': 'critical' if abs(new_q_dec - old_q_dec) >= 50 else 'high',
                                    'model_item': model,
                                    'material_type': 'accessory',
                                    'material_id_snapshot': str(acc_obj.accessory_id_ref or acc_obj.pk),
                                    'material_name_snapshot': acc_obj.accessory_name or acc_obj.accessory_code or 'إكسسوار',
                                    'before_payload': {
                                        'target_kind': 'model_accessory',
                                        'action': 'update',
                                        'model_accessory_id': acc_obj.pk,
                                        'accessory_id': acc_obj.accessory_id_ref,
                                        'accessory_code': acc_obj.accessory_code or '',
                                        'accessory_name': acc_obj.accessory_name or '',
                                        'planned_quantity': float(old_q_dec),
                                        'issued_qty': float(old_q_dec),
                                        'is_issued': True,
                                        'unit': unit_lbl,
                                        'warehouse_stock': old_stk,
                                    },
                                    'after_payload': {
                                        'target_kind': 'model_accessory',
                                        'action': 'update',
                                        'model_accessory_id': acc_obj.pk,
                                        'accessory_id': acc_obj.accessory_id_ref,
                                        'accessory_code': acc_obj.accessory_code or '',
                                        'accessory_name': acc_obj.accessory_name or '',
                                        'planned_quantity': float(new_q_dec),
                                        'issued_qty': float(new_q_dec) if new_q_dec > 0 else 0.0,
                                        'is_issued': bool(new_q_dec > 0),
                                        'unit': unit_lbl,
                                        'warehouse_stock': new_stk,
                                    },
                                    'stock_delta': Decimal(str(new_stk)) - Decimal(str(old_stk)),
                                })
                                plan_changes.append({
                                    'field': f'acc_{acc_obj.pk}',
                                    'label': f'كمية إكسسوار مصروف ({acc_obj.accessory_name or acc_obj.accessory_code})',
                                    'old': f'{float(old_q_dec):g}',
                                    'new': f'{float(new_q_dec):g}',
                                })
                        else:
                            old_q_dec = to_decimal(acc_obj.planned_quantity, Decimal('0'), places=3)
                            if old_q_dec != new_q_dec:
                                acc_obj.planned_quantity = new_q_dec
                                acc_obj.save(update_fields=['planned_quantity'])
                                if is_post_cutting:
                                    pending_anomalies.append({
                                        'anomaly_type': 'post_issue_accessory_edit',
                                        'severity': 'medium',
                                        'model_item': model,
                                        'material_type': 'accessory',
                                        'material_id_snapshot': str(acc_obj.accessory_id_ref or acc_obj.pk),
                                        'material_name_snapshot': acc_obj.accessory_name or acc_obj.accessory_code or 'إكسسوار',
                                        'before_payload': {
                                            'target_kind': 'model_accessory',
                                            'action': 'update',
                                            'model_accessory_id': acc_obj.pk,
                                            'accessory_id': acc_obj.accessory_id_ref,
                                            'accessory_code': acc_obj.accessory_code or '',
                                            'accessory_name': acc_obj.accessory_name or '',
                                            'planned_quantity': float(old_q_dec),
                                            'issued_qty': 0.0,
                                            'is_issued': False,
                                            'unit': acc_obj.unit or 'قطعة',
                                            'warehouse_stock': 0.0,
                                        },
                                        'after_payload': {
                                            'target_kind': 'model_accessory',
                                            'action': 'update',
                                            'model_accessory_id': acc_obj.pk,
                                            'accessory_id': acc_obj.accessory_id_ref,
                                            'accessory_code': acc_obj.accessory_code or '',
                                            'accessory_name': acc_obj.accessory_name or '',
                                            'planned_quantity': float(new_q_dec),
                                            'issued_qty': 0.0,
                                            'is_issued': False,
                                            'unit': acc_obj.unit or 'قطعة',
                                            'warehouse_stock': 0.0,
                                        },
                                        'stock_delta': Decimal('0'),
                                    })
                                plan_changes.append({
                                    'field': f'acc_{acc_obj.pk}',
                                    'label': f'كمية إكسسوار ({acc_obj.accessory_name or acc_obj.accessory_code})',
                                    'old': f'{float(old_q_dec):g}',
                                    'new': f'{float(new_q_dec):g}',
                                })

                if 'mainMarkerUrl' in data:
                    model.main_marker_url = data['mainMarkerUrl'] or ''
                if 'printMarkerUrl' in data:
                    model.print_marker_url = data['printMarkerUrl'] or ''
                if can_design_notes:
                    if 'designNotes' in data:
                        model.design_notes = data['designNotes'] or ''
                    if 'notesShirt' in data:
                        model.notes_shirt = data['notesShirt'] or ''
                    if 'notesPants' in data:
                        model.notes_pants = data['notesPants'] or ''
                    if 'notesJacket' in data:
                        model.notes_jacket = data['notesJacket'] or ''
                    if 'notes_jacket' in data:
                        model.notes_jacket = data['notes_jacket'] or ''
                if 'targetCutQuantity' in data and data['targetCutQuantity'] is not None:
                    model.target_cut_quantity = int(
                        parse_finite_float(data['targetCutQuantity'], 'العدد المستهدف للقص', default=0, minimum=0)
                    )

                model._skip_timeline_signal = True
                model.save()

                # Sync reserved_quantity (deducted from Available for Design only, NOT from actual total stock)
                sync_reserved_quantities()
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        for anom in pending_anomalies:
            record_material_anomaly(
                actor_name=user_name,
                actor_profile=profile,
                **anom,
            )

        if plan_changes:
            if acc_stock_adjusted and not stock_adjusted and not post_issue_fabric_edited:
                set_audit_meta(
                    request,
                    section='مخزن الإكسسوارات',
                    action_type='transaction',
                    target_name=model.model_code,
                    details=f"تعديل إكسسوارات التصميم بعد الصرف لموديل {model.model_code} مع تسوية رصيد المخزن تلقائياً",
                    extra_changes=plan_changes,
                    include_sudo=True,
                )
            elif stock_adjusted or post_issue_fabric_edited:
                set_audit_meta(
                    request,
                    section='مخزن القماش',
                    action_type='transaction',
                    target_name=model.model_code,
                    details=f"تعديل كمية خامات بعد القص/الصرف لموديل {model.model_code} مع تسوية رصيد المخزن تلقائياً",
                    extra_changes=plan_changes,
                    include_sudo=True,
                )
            else:
                set_audit_meta(request, extra_changes=plan_changes)

        return Response(ModelItemSerializer(model, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def issue_fabric_to_cutting(self, request, pk=None):
        target_model = self.get_object()
        try:
            assert_model_not_blocked_for_stage(target_model, 'cutting')
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        user_name = request.data.get('user_name') or 'مسؤول التصميم'

        issued_fabrics = []
        pending_accessories = []

        with transaction.atomic():
            # قفل سجل الموديل داخل المعاملة لمنع أي صرف مزدوج متزامن.
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
            if model.status not in ('مرحلة التصميم', 'تصميم'):
                return Response(
                    {
                        'error': 'تم صرف خامات هذا الموديل وتحويله لقسم القص مسبقاً ولا يمكن إعادة صرفه أو نقله مرة أخرى.'
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Optional: if reqQuantities or accQuantities were sent in the same payload, apply them first
            req_quantities = request.data.get('reqQuantities') or {}
            acc_quantities = request.data.get('accQuantities') or {}
            try:
                for req_id, qty in req_quantities.items():
                    req_obj = resolve_by_id(ModelRequirement, req_id)
                    if req_obj and req_obj.model_id == model.id:
                        parsed_req = parse_finite_float(
                            qty, 'كمية القماش المطلوبة', default=0.0, minimum=0.0
                        )
                        req_obj.planned_quantity = float(to_dec(parsed_req, Decimal('0'), places=3))
                        req_obj.save()
                for acc_id, qty in acc_quantities.items():
                    acc_obj = resolve_by_id(ModelAccessory, acc_id)
                    if acc_obj and acc_obj.model_id == model.id and not acc_obj.is_issued:
                        parsed_acc = parse_finite_float(
                            qty, 'كمية الإكسسوار المطلوبة', default=0.0, minimum=0.0
                        )
                        acc_obj.planned_quantity = to_decimal(parsed_acc, Decimal('0'), places=3)
                        acc_obj.save()
            except ValueError as exc:
                return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

            reqs = list(model.requirements.select_related('color', 'color__fabric').all())
            needed_by_color = {}
            for req in reqs:
                req_qty_dec = to_dec(req.planned_quantity, Decimal('0'), places=3)
                if req_qty_dec > Decimal('0') and req.color_id:
                    needed_by_color[req.color_id] = to_dec(
                        needed_by_color.get(req.color_id, Decimal('0')) + req_qty_dec,
                        Decimal('0'),
                        places=3,
                    )

            # قفل كل ألوان القماش المطلوبة والتحقق من كفاية الرصيد قبل خصم أي لون.
            locked_colors = {}
            shortages = []
            for color_pk in sorted(needed_by_color.keys()):
                col = FabricColor.objects.select_for_update(of=('self',)).select_related('fabric').get(pk=color_pk)
                locked_colors[color_pk] = col
                need = needed_by_color[color_pk]
                avail = to_dec(col.quantity, Decimal('0'), places=3)
                if avail < need:
                    shortages.append(
                        f"{col.fabric.name} ({col.color_code}): المتوفر {fmt_dec(avail)} والمطلوب {fmt_dec(need)}"
                    )
            if shortages:
                return Response(
                    {
                        'error': 'رصيد مخزن القماش لا يكفي لصرف خامات الموديل: ' + ' | '.join(shortages),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            for req in reqs:
                req_qty_dec = to_dec(req.planned_quantity, Decimal('0'), places=3)
                if req_qty_dec > Decimal('0') and req.color_id in locked_colors:
                    col = locked_colors[req.color_id]
                    col_qty_dec = to_dec(col.quantity, Decimal('0'), places=3)
                    col_res_dec = to_dec(col.reserved_quantity, Decimal('0'), places=3)
                    col.quantity = float(max(Decimal('0'), to_dec(col_qty_dec - req_qty_dec, Decimal('0'), places=3)))
                    col.reserved_quantity = float(max(Decimal('0'), to_dec(col_res_dec - req_qty_dec, Decimal('0'), places=3)))
                    col.save()
                    if not req.unit_price_snapshot:
                        # التقاط السعر التاريخي للمتطلب إن لم يُلتقط وقت الربط.
                        req.unit_price_snapshot = col.price_per_unit or 0
                        req.save(update_fields=['unit_price_snapshot'])
                    FabricTransaction.objects.create(
                        color=col,
                        fabric=col.fabric,
                        model=model,
                        model_code_ref=model.model_code,
                        notes=f"صرف خامات للقص - قطعة: {req.part_name}",
                        operation='deduct',
                        amount=float(req_qty_dec),
                        timestamp=now_str,
                        # سعر الوحدة التاريخي وقت الصرف (يُستخدم في قسم الحسابات لاحقاً).
                        unit_price_snapshot=col.price_per_unit or 0,
                        # ربط المورد تلقائياً من بطاقة الخامة المسجل عليها المورد.
                        supplier=resolve_supplier_link(
                            None,
                            getattr(col.fabric, 'supplier_id_ref', None),
                            getattr(col.fabric, 'supplier', None),
                        ),
                    )
                    issued_fabrics.append({
                        'part_name': req.part_name,
                        'fabric_name': col.fabric.name,
                        'color_code': col.color_code,
                        'planned_quantity': float(req_qty_dec),
                        'unit': col.fabric.unit,
                    })

            # الإكسسوارات لا تُخصم من الرصيد الفعلي هنا؛ تبقى محجوزة (reserved) حتى
            # يؤكّد أمين مخزن الإكسسوارات الصرف الفعلي من شاشة «أذونات صرف الموديلات».
            # نسجّل فقط قائمة معلوماتية بما هو بانتظار الصرف في التايم لاين.
            # استعلام جديد يتجاوز كاش الـ prefetch حتى تعكس الكميات آخر تعديل من التصميم.
            for m_acc in ModelAccessory.objects.filter(model=model).order_by('id'):
                pending_accessories.append({
                    'accessory_name': m_acc.accessory_name,
                    'target_type': m_acc.target_type,
                    'planned_quantity': float(m_acc.planned_quantity or 0),
                    'unit': m_acc.unit,
                })

            model.status = 'في القص'
            model.cut_at = timezone.now().isoformat()
            # مزامنة مراحل كل القطع مع الحالة العامة حتى لا يظهر الموديل في قسم آخر.
            set_all_part_stages(model, 'cutting', save=False)
            if (model.routing_mode or 'legacy') == 'custom':
                for rp in ModelRoutingPiece.objects.select_for_update().filter(model_item=model):
                    advance_routing_piece(rp, 'design')
            model._skip_timeline_signal = True
            model.save()

            # Re-sync reserved quantities after moving model to 'في القص'
            sync_reserved_quantities()

            # فحص انخفاض الأقمشة المصروفة تحت حد الأمان لإرسال تنبيه بوت المصنع (low_stock)
            try:
                gs = GlobalSettings.objects.first()
                fab_threshold = float(getattr(gs, 'fabric_alert_threshold', 20) or 20)
                if fab_threshold > 0 and issued_fabrics:
                    low_msgs = []
                    for req in reqs:
                        col = req.color
                        if col and float(col.quantity or 0) <= fab_threshold:
                            lbl = f"{col.fabric.name} - {col.color_code}" + (f" ({col.color_name})" if col.color_name else '')
                            low_msgs.append(f"{lbl}: متبقي {float(col.quantity or 0):g} {col.fabric.unit}")
                    if low_msgs:
                        from .views_chat import emit_chat_bot_alert
                        emit_chat_bot_alert(
                            'low_stock',
                            f"⚠️ تنبيه نقص قماش بعد الصرف للموديل {model.model_code}: " + " | ".join(low_msgs[:4]),
                            model_item=model,
                        )
            except Exception:
                pass

            combined_notes = f"تم صرف الأقمشة للعدد المستهدف {model.target_cut_quantity} قطعة"
            if model.design_notes:
                combined_notes += f" | ملاحظات التصميم: {model.design_notes}"
            combined_notes += " | الإكسسوارات تبقى محجوزة حتى يتم صرفها من مخزن الإكسسوارات"

            ModelTimeline.objects.create(
                model=model,
                stage='في القص',
                title='صرف القماش والتحويل لقسم القص',
                notes=combined_notes,
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'design_to_cutting',
                    'target_cut_quantity': model.target_cut_quantity,
                    'main_marker_url': model.main_marker_url,
                    'print_marker_url': model.print_marker_url,
                    'design_notes': model.design_notes or '',
                    'notes_shirt': model.notes_shirt or '',
                    'notes_pants': model.notes_pants or '',
                    'issued_fabrics': issued_fabrics,
                    'pending_accessories': pending_accessories,
                    'operator_name': user_name,
                    'worker_notes': model.design_notes or model.notes_shirt or model.notes_pants,
                }
            )

        set_audit_meta(
            request,
            section='مخزن القماش',
            action_type='transaction',
            target_name=model.model_code,
            details=f"صرف خامات القماش للموديل {model.model_code} وتحويله إلى قسم القص ({len(issued_fabrics)} خامة)",
        )
        return Response(ModelItemSerializer(model, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def issue_accessories(self, request, pk=None):
        """صرف وتسليم إكسسوارات الموديل فعلياً من مخزن الإكسسوارات.

        - يخصم الكمية نهائياً من الرصيد الفعلي ``Accessory.current_stock``.
        - يحرّر الحجز تلقائياً (is_issued = True ثم ``sync_reserved_quantities``).
        - يسجّل حركة خصم ``AccessoryTransaction`` + اسم المستلم + المنفّذ.
        - يدعم اختيارياً ``accessory_ids`` و ``quantities`` (إذا تغيّرت الكمية حسب العدد الفعلي).
        """
        model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        data = request.data or {}

        issued_to = (data.get('issued_to') or data.get('issuedTo') or '').strip()
        notes = (data.get('notes') or '').strip()
        profile_name = ''
        if profile and not is_sudo_account(profile):
            profile_name = (getattr(profile, 'real_name', '') or '').strip()
        user_name = (
            (data.get('user_name') or '').strip()
            or profile_name
            or 'أمين مخزن الإكسسوارات'
        )
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        accessory_ids = data.get('accessory_ids') or data.get('accessoryIds') or []
        if isinstance(accessory_ids, str):
            accessory_ids = [accessory_ids]
        target_keys = {str(x).strip() for x in accessory_ids if str(x).strip()}

        raw_quantities = data.get('quantities') or data.get('accQuantities') or {}
        if not isinstance(raw_quantities, dict):
            raw_quantities = {}
        quantities = {str(k).strip(): v for k, v in raw_quantities.items()}

        target_label_map = {
            'jacket': 'جاكيت',
            'pants': 'بنطلون',
            'single': 'قطعة واحدة',
            'shirt': 'تيشرت',
        }

        issued_list = []

        with transaction.atomic():
            pending_qs = (
                ModelAccessory.objects.select_for_update()
                .filter(model=model, is_issued=False)
                .exclude(accessory_id_ref__isnull=True)
                .exclude(accessory_id_ref='')
            )
            pending = list(pending_qs)
            if target_keys:
                pending = [
                    m_acc for m_acc in pending
                    if str(m_acc.id) in target_keys or str(get_ext_id(m_acc)) in target_keys
                ]

            if not pending:
                return Response(
                    {'error': 'لا توجد إكسسوارات بانتظار الصرف لهذا الموديل.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # تجميع الكميات المطلوبة لكل إكسسوار لضمان كفاية الرصيد قبل أي خصم (بدقة 3 كسور عشرية 0.001).
            resolved = []
            required_by_acc = {}
            for m_acc in pending:
                acc_item = resolve_by_id(Accessory, m_acc.accessory_id_ref)
                if not acc_item:
                    continue
                raw_qty = quantities.get(str(m_acc.id))
                if raw_qty is None:
                    raw_qty = quantities.get(str(get_ext_id(m_acc)))
                fallback_dec = to_decimal(m_acc.planned_quantity, Decimal('0'), places=3)
                qty_dec = to_decimal(raw_qty, fallback_dec, places=3) if raw_qty is not None else fallback_dec
                if qty_dec < 0:
                    qty_dec = Decimal('0')
                if qty_dec <= 0:
                    continue
                resolved.append((m_acc, acc_item, qty_dec))
                required_by_acc[acc_item.pk] = (
                    required_by_acc.get(acc_item.pk, Decimal('0')) + qty_dec
                ).quantize(Decimal('0.001'))

            if not resolved:
                return Response(
                    {'error': 'الكميات المطلوبة للصرف صفرية؛ لا يوجد ما يتم صرفه.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # قفل أصناف المخزن والتحقق من كفاية الرصيد داخل نفس المعاملة.
            locked_items = {}
            shortages = []
            for acc_pk, need_dec in required_by_acc.items():
                item = Accessory.objects.select_for_update().get(pk=acc_pk)
                locked_items[acc_pk] = item
                available_dec = to_decimal(item.current_stock, Decimal('0'), places=3)
                if available_dec + Decimal('0.000001') < need_dec:
                    shortages.append(f"{item.name}: المتاح {float(available_dec):g} والمطلوب {float(need_dec):g}")
            if shortages:
                return Response(
                    {
                        'error': 'الرصيد الفعلي غير كافٍ لصرف بعض الإكسسوارات: '
                                 + ' | '.join(shortages)
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            for m_acc, acc_item, qty_dec in resolved:
                item = locked_items[acc_item.pk]
                item.current_stock = max(
                    Decimal('0'),
                    (to_decimal(item.current_stock, Decimal('0'), places=3) - qty_dec).quantize(Decimal('0.001')),
                )
                item.save(update_fields=['current_stock'])

                if not m_acc.unit_price_snapshot:
                    m_acc.unit_price_snapshot = item.price_per_unit or 0

                label = target_label_map.get(m_acc.target_type, 'تيشرت')
                txn_notes = f"صرف إكسسوار للتسليم ({label}) - موديل: {model.model_code}"
                if issued_to:
                    txn_notes += f" | المستلم: {issued_to}"
                if notes:
                    txn_notes += f" | ملاحظات: {notes}"
                AccessoryTransaction.objects.create(
                    accessory=item,
                    accessory_code=item.code,
                    accessory_name=item.name,
                    operation='deduct',
                    amount=qty_dec,
                    model=model,
                    model_code_ref=model.model_code,
                    notes=txn_notes,
                    timestamp=now_str,
                    unit_price_snapshot=item.price_per_unit or 0,
                    supplier=resolve_supplier_link(
                        None,
                        getattr(item, 'supplier_id_ref', None),
                        getattr(item, 'supplier', None),
                    ),
                )

                m_acc.is_issued = True
                m_acc.issued_quantity = qty_dec
                m_acc.issued_to = issued_to
                m_acc.issued_at = now_str
                m_acc.issued_by = user_name
                m_acc.save(update_fields=[
                    'is_issued', 'issued_quantity', 'issued_to', 'issued_at',
                    'issued_by', 'unit_price_snapshot',
                ])

                issued_list.append({
                    'accessory_id': get_ext_id(item),
                    'accessory_code': item.code,
                    'accessory_name': item.name,
                    'target_type': m_acc.target_type,
                    'issued_quantity': float(qty_dec),
                    'unit': m_acc.unit,
                })

            # تحرير الحجز: يُعاد احتساب reserved_quantity من البنود غير المصروفة فقط.
            sync_reserved_quantities()

            notes_parts = [
                f"تم صرف {len(issued_list)} صنف إكسسوار للموديل {model.model_code}"
            ]
            if issued_to:
                notes_parts.append(f"المستلم: {issued_to}")
            notes_parts.append(f"المنفّذ: {user_name}")
            if notes:
                notes_parts.append(notes)
            combined_notes = ' | '.join(notes_parts)

            ModelTimeline.objects.create(
                model=model,
                stage=model.status or 'في القص',
                title='صرف وتسليم الإكسسوارات من مخزن الإكسسوارات',
                notes=combined_notes,
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'accessory_issue',
                    'issued_to': issued_to,
                    'issued_by': user_name,
                    'issued_accessories': issued_list,
                    'notes': notes,
                },
            )

        # مسح كاش الـ prefetch حتى يعكس الرد أحدث حالة صرف للإكسسوارات.
        model._prefetched_objects_cache = {}
        set_audit_meta(
            request,
            section='مخزن الإكسسوارات',
            action_type='transaction',
            target_name=model.model_code,
            details=(
                f"صرف وتسليم {len(issued_list)} صنف إكسسوار للموديل {model.model_code}"
                + (f" — المستلم: {issued_to}" if issued_to else "")
            ),
            changes=[
                {
                    'field': f"issue_acc_{item['accessory_id']}",
                    'label': f"{item['accessory_name']} ({item['accessory_code']})",
                    'old': 'محجوز',
                    'new': f"تم صرف {item['issued_quantity']:g} {item['unit']}",
                }
                for item in issued_list
            ],
        )
        try:
            low_acc_msgs = []
            for item in issued_list:
                acc_obj = resolve_by_id(Accessory, item.get('accessory_id'))
                if acc_obj and acc_obj.deficit_quantity > 0:
                    low_acc_msgs.append(
                        f"{acc_obj.name}: متبقي {float(acc_obj.current_stock or 0):g} {acc_obj.unit} (حد الأمان {float(acc_obj.min_threshold or 0):g})"
                    )
            if low_acc_msgs:
                from .views_chat import emit_chat_bot_alert
                emit_chat_bot_alert(
                    'low_stock',
                    f"⚠️ تنبيه نقص إكسسوار بعد الصرف للموديل {model.model_code}: " + " | ".join(low_acc_msgs[:4]),
                    model_item=model,
                )
        except Exception:
            pass
        return Response({
            'message': 'تم صرف وتسليم الإكسسوارات وتحديث رصيد المخزن بنجاح.',
            'model': ModelItemSerializer(model, context={'request': request}).data,
            'issued_accessories': issued_list,
        })

    @action(detail=True, methods=['post'])
    def return_fabric_to_warehouse(self, request, pk=None):
        """إرجاع فائض قماش غير مستخدم من قسم القص إلى مخزن القماش (مبني على دفتر الصرف الفعلي)."""
        target_model = self.get_object()
        if target_model.status in DESIGN_STAGES:
            return Response(
                {'error': 'لا يمكن إرجاع قماش لموديل ما زال في مرحلة التصميم ولم يُصرف له قماش للقص بعد.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        requirement_id = (
            request.data.get('requirement_id')
            or request.data.get('requirementId')
            or request.data.get('req_id')
        )
        if not requirement_id:
            return Response(
                {'error': 'يجب تحديد متطلب القماش المراد إرجاع فائضه'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        quantity_dec = to_dec(request.data.get('quantity'), Decimal('0'), places=3)
        raw_defect = (
            request.data.get('defect_quantity')
            if 'defect_quantity' in request.data
            else (
                request.data.get('defectQuantity')
                if 'defectQuantity' in request.data
                else (
                    request.data.get('defects_quantity')
                    if 'defects_quantity' in request.data
                    else request.data.get('defects')
                )
            )
        )
        defect_dec = to_dec(raw_defect, Decimal('0'), places=3)
        if quantity_dec < Decimal('0') or defect_dec < Decimal('0'):
            return Response(
                {'error': 'كمية الإرجاع وكمية العيوب لا يمكن أن تكون سالبة'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if quantity_dec <= Decimal('0') and defect_dec <= Decimal('0'):
            return Response(
                {'error': 'يجب إدخال كمية إرجاع أو كمية عيوب أكبر من صفر'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        total_settled_dec = (quantity_dec + defect_dec).quantize(Decimal('0.001'))
        quantity = float(quantity_dec)
        defect_quantity = float(defect_dec)

        profile = getattr(request, 'user_profile', None)
        notes = str(request.data.get('notes') or '').strip()
        # ملاحظات القص تُحفظ فقط لمن يملك صلاحية كتابتها؛ حركة المخزن تُسجل دائماً.
        if notes and profile is not None and not profile.has_perm('can_add_cutting_notes'):
            notes = ''
        user_name = request.data.get('user_name') or (
            getattr(profile, 'real_name', '') if profile else ''
        ) or 'مسؤول القص'
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        with transaction.atomic():
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
            req_lookup = resolve_by_id(ModelRequirement, requirement_id)
            if req_lookup is None or req_lookup.model_id != model.id:
                return Response(
                    {'error': 'متطلب القماش غير موجود أو لا يتبع هذا الموديل'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            req = (
                ModelRequirement.objects.select_for_update(of=('self',))
                .select_related('color', 'color__fabric')
                .get(pk=req_lookup.pk)
            )
            planned_dec = max(Decimal('0.000'), to_dec(req.planned_quantity, Decimal('0'), places=3))
            planned = float(planned_dec)
            if planned_dec <= Decimal('0'):
                return Response(
                    {'error': 'لا توجد كمية مخططة متبقية لهذا المتطلب لإرجاع فائض منها'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if total_settled_dec > planned_dec + Decimal('0.0005'):
                return Response(
                    {
                        'error': (
                            f'إجمالي المرتجع والعيوب ({fmt_dec(total_settled_dec)}) '
                            f'أكبر من الكمية المتبقية بالموديل ({fmt_dec(planned_dec)})'
                        )
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not req.color_id:
                return Response(
                    {'error': 'متطلب القماش غير مرتبط بلون/صنف مخزني'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            col = (
                FabricColor.objects.select_for_update(of=('self',))
                .select_related('fabric')
                .get(pk=req.color_id)
            )
            fabric = col.fabric
            fabric_name = fabric.name if fabric else ''
            unit = (fabric.unit if fabric else '') or 'كجم'
            color_code = col.color_code or ''
            color_name = col.color_name or ''

            # حارس صلب مبني على دفتر الصرف الفعلي (FabricTransaction) - المقصوص الفعلي في الفرشات - الإقفالات
            ledger = get_model_color_fabric_ledger(model, col.pk)
            actual_net_issued_dec = ledger['actual_net_issued_kg']
            actual_cut_dec = ledger['actual_cut_kg']
            closed_disp_dec = ledger.get('closed_disposition_kg', Decimal('0.000'))
            returnable_surplus_dec = ledger['returnable_surplus_kg']

            if total_settled_dec > returnable_surplus_dec + Decimal('0.0005'):
                if actual_net_issued_dec < actual_cut_dec:
                    err_msg = (
                        f'لا يمكن إرجاع فائض قماش للون ({color_code or color_name}): '
                        f'المصروف الفعلي من المخزن ({fmt_dec(actual_net_issued_dec)} {unit}) '
                        f'أقل من المقصوص فعلياً بالفرشات ({fmt_dec(actual_cut_dec)} {unit})، '
                        f'والحد الأقصى للفائض القابل للإرجاع هو 0 {unit}. '
                        f'يوجد فرق تاريخي يتطلب التسوية أولاً في شاشة «رقابة الخامات والانحرافات».'
                    )
                else:
                    closed_part = (
                        f'، والمقفول كتفاصيل/هالك قص {fmt_dec(closed_disp_dec)} {unit}'
                        if closed_disp_dec > Decimal('0')
                        else ''
                    )
                    err_msg = (
                        f'لا يمكن إرجاع/تسوية {fmt_dec(total_settled_dec)} {unit} للون ({color_code or color_name}): '
                        f'المصروف الفعلي من المخزن {fmt_dec(actual_net_issued_dec)} {unit}، '
                        f'والمقصوص فعلياً بالفرشات {fmt_dec(actual_cut_dec)} {unit}{closed_part}، '
                        f'والحد الأقصى للفائض القابل للإرجاع هو {fmt_dec(returnable_surplus_dec)} {unit} فقط.'
                    )
                return Response(
                    {
                        'error': err_msg,
                        'detail': err_msg,
                        'actual_issued_kg': float(actual_net_issued_dec),
                        'actual_cut_kg': float(actual_cut_dec),
                        'closed_disposition_kg': float(closed_disp_dec),
                        'returnable_surplus_kg': float(returnable_surplus_dec),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            new_planned_dec = max(Decimal('0.000'), (planned_dec - total_settled_dec).quantize(Decimal('0.001')))
            new_planned = float(new_planned_dec)
            req.planned_quantity = new_planned
            req.save(update_fields=['planned_quantity'])

            # الكمية السليمة فقط تعود للرصيد الفعلي؛ العيوب تُسجل كهدر ولا تُضاف للمخزن.
            old_wh_dec = to_dec(col.quantity, Decimal('0'), places=3)
            new_wh_dec = (old_wh_dec + quantity_dec).quantize(Decimal('0.001'))
            col.quantity = float(new_wh_dec)
            col.save(update_fields=['quantity'])

            # الحفاظ على حجوزات التصميم متوافقة مع الكميات المخططة بعد الإرجاع.
            sync_reserved_quantities()

            txn = None
            if quantity_dec > Decimal('0'):
                txn_note = f"إرجاع فائض قماش من القص - قطعة: {req.part_name}"
                if notes:
                    txn_note += f" | ملاحظات: {notes}"
                txn = FabricTransaction.objects.create(
                    color=col,
                    fabric=col.fabric,
                    model=model,
                    operation='add',
                    amount=quantity,
                    unit_price_snapshot=float(
                        req.unit_price_snapshot
                        or getattr(col, 'price_per_unit', 0)
                        or 0
                    ),
                    notes=txn_note,
                    model_code_ref=model.model_code or '',
                    timestamp=now_str,
                    supplier=resolve_supplier_link(
                        None,
                        getattr(col.fabric, 'supplier_id_ref', None),
                        getattr(col.fabric, 'supplier', None),
                    ),
                )

            # العيوب تُسجل كحركة مستقلة (لا تُضاف للرصيد) لتظهر في الجرد والتقارير.
            defect_txn = None
            if defect_dec > Decimal('0'):
                defect_note = (
                    f"عيب قماش / نسيج - قطعة: {req.part_name} "
                    f"(لم يُعد للمخزن لوجود عيوب)"
                )
                if notes:
                    defect_note += f" | ملاحظات: {notes}"
                defect_txn = FabricTransaction.objects.create(
                    color=col,
                    fabric=col.fabric,
                    model=model,
                    operation='defect',
                    amount=defect_quantity,
                    unit_price_snapshot=float(
                        req.unit_price_snapshot
                        or getattr(col, 'price_per_unit', 0)
                        or 0
                    ),
                    notes=defect_note,
                    model_code_ref=model.model_code or '',
                    timestamp=now_str,
                    supplier=None,
                )

            tl_notes = (
                f"إرجاع {fmt_dec(quantity_dec)} {unit} من لون {color_code or color_name} "
                f"({req.part_name}) إلى مخزن القماش | المتبقي بالموديل: {fmt_dec(new_planned_dec)} {unit}"
            )
            if defect_dec > Decimal('0'):
                tl_notes += f" | عيوب قماش مسجلة: {fmt_dec(defect_dec)} {unit}"
            if notes:
                tl_notes += f" | ملاحظات: {notes}"
            ModelTimeline.objects.create(
                model=model,
                stage='القص',
                title='إرجاع فائض قماش إلى المخزن',
                notes=tl_notes,
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'cutting_fabric_return',
                    'requirement_id': get_ext_id(req),
                    'color_id': get_ext_id(col),
                    'fabric_name': fabric_name,
                    'color_code': color_code,
                    'color_name': color_name,
                    'part_name': req.part_name,
                    'unit': unit,
                    'returned_quantity': quantity,
                    'defect_quantity': defect_quantity,
                    'remaining_planned_quantity': new_planned,
                    'warehouse_quantity_after': float(new_wh_dec),
                    'operator_name': user_name,
                    'worker_notes': notes,
                },
            )
            updated_ledger_map = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})

        # إظهار الحركة الجديدة داخل التايملاين المُعاد في نفس الاستجابة.
        if hasattr(model, '_prefetched_objects_cache'):
            model._prefetched_objects_cache = {}

        if defect_dec > Decimal('0'):
            message = (
                f'تم إرجاع {fmt_dec(quantity_dec)} {unit} من فائض القص إلى مخزن القماش '
                f'وتسجيل {fmt_dec(defect_dec)} {unit} عيوب قماش'
            )
        else:
            message = f'تم إرجاع {fmt_dec(quantity_dec)} {unit} من فائض القص إلى مخزن القماش'
        ret_changes = [
            {
                'field': 'planned_quantity',
                'label': f'المتبقي بالموديل ({color_code or color_name})',
                'old': f'{fmt_dec(planned_dec)} {unit}',
                'new': f'{fmt_dec(new_planned_dec)} {unit}',
            },
        ]
        if quantity_dec > Decimal('0'):
            ret_changes.append({
                'field': 'warehouse_quantity',
                'label': f'رصيد المخزن ({color_code or color_name})',
                'old': f'{fmt_dec(old_wh_dec)} {unit}',
                'new': f'{fmt_dec(new_wh_dec)} {unit}',
            })
        if defect_dec > Decimal('0'):
            ret_changes.append({
                'field': 'defect_quantity',
                'label': 'عيوب قماش مسجلة',
                'old': '0',
                'new': f'{fmt_dec(defect_dec)} {unit}',
            })
        set_audit_meta(
            request,
            section='مخزن القماش',
            action_type='transaction',
            target_name=f'{model.model_code} - {color_code or color_name}',
            details=f"{message} — الموديل {model.model_code} ({req.part_name})",
            changes=ret_changes,
            include_sudo=True,
        )
        return Response({
            'message': message,
            'model': ModelItemSerializer(model, context={'request': request}).data,
            'requirement': ModelRequirementSerializer(
                req, context={'request': request, 'fabric_ledger_map': updated_ledger_map}
            ).data,
            'color': FabricColorSerializer(col, context={'request': request}).data,
            'transaction': (
                FabricTransactionSerializer(txn, context={'request': request}).data
                if txn else None
            ),
            'defect_transaction': (
                FabricTransactionSerializer(defect_txn, context={'request': request}).data
                if defect_txn else None
            ),
        })

    @action(detail=True, methods=['post'], url_path='close-fabric-surplus')
    def close_fabric_surplus(self, request, pk=None):
        """
        إقفال متبقي قماش القص دون إرجاع للمخزن:
        - trims_details: تخصيص لتفاصيل/ملحقات الموديل (شرايط، بييه، كول، أساور، جيوب)
        - cutting_waste: إقفال كهالك قص / بواقي
        """
        target_model = self.get_object()
        if target_model.status in DESIGN_STAGES:
            return Response(
                {'error': 'لا يمكن إقفال متبقي قماش لموديل ما زال في مرحلة التصميم ولم يُصرف له قماش بعد.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        color_ref = (
            request.data.get('fabric_color_id')
            or request.data.get('fabricColorId')
            or request.data.get('color_id')
            or request.data.get('colorId')
        )
        if not color_ref:
            return Response(
                {'error': 'يجب تحديد لون القماش (fabric_color_id).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        disposition_type = str(request.data.get('disposition_type') or '').strip()
        if disposition_type not in ('trims_details', 'cutting_waste'):
            return Response(
                {'error': 'نوع الإقفال غير صالح؛ المسموح trims_details أو cutting_waste فقط.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_weight = request.data.get('weight_kg')
        if raw_weight is None or str(raw_weight).strip() == '':
            return Response(
                {'error': 'يجب إدخال الوزن المراد إقفاله (weight_kg).'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        weight_dec = to_dec(raw_weight, Decimal('-1'), places=3)
        if weight_dec <= Decimal('0'):
            return Response(
                {'error': 'الوزن المراد إقفاله يجب أن يكون أكبر من صفر.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        note = str(request.data.get('note') or '').strip()
        profile = getattr(request, 'user_profile', None)
        actor_name = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or 'مسؤول القص'
        )
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        type_label = CUTTING_DISPOSITION_TYPE_LABELS.get(disposition_type, disposition_type)

        with transaction.atomic():
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
            col = resolve_by_id(FabricColor, color_ref)
            if col is None:
                return Response(
                    {'error': 'لون القماش غير موجود.'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            fabric = Fabric.objects.filter(pk=col.fabric_id).first() if col.fabric_id else None
            unit = (fabric.unit if fabric and fabric.unit else 'كجم')
            color_label = f'{col.color_code}' + (f' ({col.color_name})' if col.color_name else '')

            ledger = get_model_color_fabric_ledger(model, col.pk)
            returnable_surplus_dec = ledger['returnable_surplus_kg']
            if weight_dec > returnable_surplus_dec:
                err_msg = (
                    f'لا يمكن إقفال {fmt_dec(weight_dec)} {unit} للون ({color_label}): '
                    f'الحد الأقصى للمتبقي المفتوح هو {fmt_dec(returnable_surplus_dec)} {unit} فقط.'
                )
                return Response(
                    {
                        'error': err_msg,
                        'detail': err_msg,
                        'returnable_surplus_kg': float(returnable_surplus_dec),
                        'actual_issued_kg': float(ledger['actual_net_issued_kg']),
                        'actual_cut_kg': float(ledger['actual_cut_kg']),
                        'closed_disposition_kg': float(ledger['closed_disposition_kg']),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            disp = CuttingFabricDisposition.objects.create(
                model=model,
                fabric_color=col,
                disposition_type=disposition_type,
                weight_kg=weight_dec,
                note=note,
                created_by=actor_name[:150],
            )

            updated_ledger_map = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})
            updated_entry = updated_ledger_map.get((model.pk, col.pk))
            remaining_after = (
                updated_entry['returnable_surplus_kg'] if updated_entry else Decimal('0.000')
            )

            tl_note = (
                f'إقفال متبقي قماش القص ({type_label}) للون {color_label} بوزن {fmt_dec(weight_dec)} {unit} '
                f'(بدون تعديل رصيد المخزن) | المتبقي المفتوح بعد الإقفال: {fmt_dec(remaining_after)} {unit}'
            )
            if note:
                tl_note += f' | ملاحظة: {note}'

            ModelTimeline.objects.create(
                model=model,
                stage='القص',
                title=f'إقفال متبقي قص: {type_label}',
                notes=tl_note,
                user=actor_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'cutting_fabric_disposition',
                    'disposition_id': disp.pk,
                    'disposition_type': disposition_type,
                    'color_id': get_ext_id(col),
                    'color_code': col.color_code,
                    'color_name': col.color_name,
                    'weight_kg': float(weight_dec),
                    'remaining_surplus_kg': float(remaining_after),
                    'note': note,
                },
            )

            log_action(
                request,
                section='القص',
                action_type='cutting_fabric_disposition',
                target_name=f'{model.model_code} - {color_label}',
                details=tl_note,
                changes=[
                    {'field': 'disposition_type', 'label': 'نوع الإقفال', 'old': 'متبقي مفتوح', 'new': type_label},
                    {
                        'field': 'weight_kg',
                        'label': f'الوزن المقفول ({color_label})',
                        'old': '0',
                        'new': f'{fmt_dec(weight_dec)} {unit}',
                    },
                    {
                        'field': 'returnable_surplus_kg',
                        'label': 'المتبقي القابل للإرجاع',
                        'old': f'{fmt_dec(returnable_surplus_dec)} {unit}',
                        'new': f'{fmt_dec(remaining_after)} {unit}',
                    },
                ],
                user=profile,
                include_sudo=True,
            )
            request._audit_already_logged = True

        bump_cache_version('state', 'notifications')
        reqs = list(ModelRequirement.objects.select_related('model', 'color').filter(model=model))
        return Response(
            {
                'message': f'تم إقفال {fmt_dec(weight_dec)} {unit} ({type_label}) بنجاح دون تعديل رصيد المخزن.',
                'disposition': CuttingFabricDispositionSerializer(disp, context={'request': request}).data,
                'ledger': {
                    'trims_details_kg': float(updated_entry['trims_details_kg']) if updated_entry else 0.0,
                    'cutting_waste_kg': float(updated_entry['cutting_waste_kg']) if updated_entry else 0.0,
                    'closed_disposition_kg': float(updated_entry['closed_disposition_kg']) if updated_entry else 0.0,
                    'returnable_surplus_kg': float(remaining_after),
                    'dispositions': list(updated_entry['dispositions']) if updated_entry else [],
                },
                'requirements': ModelRequirementSerializer(
                    reqs, many=True, context={'request': request, 'fabric_ledger_map': updated_ledger_map}
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(
        detail=True,
        methods=['delete'],
        url_path=r'close-fabric-surplus/(?P<disposition_id>\d+)',
    )
    def delete_fabric_surplus_disposition(self, request, pk=None, disposition_id=None):
        """إلغاء / حذف إقفال متبقي قماش قص مسجّل وإعادة فتح الرصيد القابل للتسوية."""
        target_model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        actor_name = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or 'مسؤول القص'
        )
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        with transaction.atomic():
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
            disp = (
                CuttingFabricDisposition.objects.select_for_update(of=('self',))
                .filter(pk=disposition_id, model=model)
                .first()
            )
            if disp is None:
                return Response(
                    {'error': 'سجل إقفال المتبقي غير موجود أو لا يتبع هذا الموديل.'},
                    status=status.HTTP_404_NOT_FOUND,
                )

            col_pk = disp.fabric_color_id
            col = FabricColor.objects.filter(pk=col_pk).first()
            fabric = Fabric.objects.filter(pk=col.fabric_id).first() if col and col.fabric_id else None
            unit = (fabric.unit if fabric and fabric.unit else 'كجم')
            color_label = (
                f'{col.color_code}' + (f' ({col.color_name})' if col.color_name else '')
                if col
                else str(col_pk)
            )
            weight_dec = to_dec(disp.weight_kg, Decimal('0'), places=3)
            dtype = disp.disposition_type
            type_label = CUTTING_DISPOSITION_TYPE_LABELS.get(dtype, dtype)
            old_note = disp.note or ''
            disp_pk = disp.pk

            disp.delete()

            updated_ledger_map = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})
            updated_entry = updated_ledger_map.get((model.pk, col_pk))
            remaining_after = (
                updated_entry['returnable_surplus_kg'] if updated_entry else Decimal('0.000')
            )

            tl_note = (
                f'إلغاء إقفال متبقي قص #{disp_pk} ({type_label}) للون {color_label} بوزن {fmt_dec(weight_dec)} {unit} '
                f'| المتبقي المفتوح الآن: {fmt_dec(remaining_after)} {unit}'
            )
            if old_note:
                tl_note += f' | الملاحظة السابقة: {old_note}'

            ModelTimeline.objects.create(
                model=model,
                stage='القص',
                title='إلغاء إقفال متبقي قص',
                notes=tl_note,
                user=actor_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'cutting_fabric_disposition_delete',
                    'disposition_id': disp_pk,
                    'disposition_type': dtype,
                    'color_id': get_ext_id(col) if col else str(col_pk),
                    'weight_kg': float(weight_dec),
                    'remaining_surplus_kg': float(remaining_after),
                },
            )

            log_action(
                request,
                section='القص',
                action_type='cutting_fabric_disposition_delete',
                target_name=f'{model.model_code} - {color_label}',
                details=tl_note,
                changes=[
                    {'field': 'disposition_type', 'label': 'الإقفال الملغى', 'old': f'{type_label} ({fmt_dec(weight_dec)} {unit})', 'new': 'ملغى'},
                    {
                        'field': 'returnable_surplus_kg',
                        'label': 'المتبقي القابل للإرجاع',
                        'old': '—',
                        'new': f'{fmt_dec(remaining_after)} {unit}',
                    },
                ],
                user=profile,
                include_sudo=True,
            )
            request._audit_already_logged = True

        bump_cache_version('state', 'notifications')
        reqs = list(ModelRequirement.objects.select_related('model', 'color').filter(model=model))
        return Response({
            'message': f'تم إلغاء إقفال {fmt_dec(weight_dec)} {unit} ({type_label}) وإعادة فتح الرصيد.',
            'deleted_disposition_id': disp_pk,
            'ledger': {
                'trims_details_kg': float(updated_entry['trims_details_kg']) if updated_entry else 0.0,
                'cutting_waste_kg': float(updated_entry['cutting_waste_kg']) if updated_entry else 0.0,
                'closed_disposition_kg': float(updated_entry['closed_disposition_kg']) if updated_entry else 0.0,
                'returnable_surplus_kg': float(remaining_after),
                'dispositions': list(updated_entry['dispositions']) if updated_entry else [],
            },
            'requirements': ModelRequirementSerializer(
                reqs, many=True, context={'request': request, 'fabric_ledger_map': updated_ledger_map}
            ).data,
        })

    @action(detail=True, methods=['post'])
    def finish_cutting(self, request, pk=None):
        target_model = self.get_object()
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        user_name = request.data.get('user_name') or 'مسؤول القص'
        notes = (request.data.get('notes') or '').strip()

        raw_rg_id = request.data.get('routing_group_id') if 'routing_group_id' in request.data else request.data.get('routingGroupId')
        raw_rp_id = request.data.get('routing_piece_id') if 'routing_piece_id' in request.data else request.data.get('routingPieceId')

        # Optional per-part granularity: a single part key, a list of parts, or
        # nothing (finish cutting for every part of the model).
        requested_parts = request.data.get('parts') or request.data.get('part_types')
        if isinstance(requested_parts, str):
            requested_parts = [requested_parts]
        single_part = request.data.get('part_type') or request.data.get('partType')
        if single_part and not requested_parts:
            requested_parts = [single_part]

        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=target_model.pk)
            if (model.routing_mode or 'legacy') == 'custom':
                target_group = None
                target_piece = None
                if raw_rg_id not in (None, ''):
                    try:
                        rg_id = int(raw_rg_id)
                    except (TypeError, ValueError):
                        return Response({'error': 'معرف مجموعة خط السير غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
                    target_group = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
                    if not target_group:
                        return Response({'error': 'مجموعة خط السير غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                elif raw_rp_id not in (None, ''):
                    try:
                        rp_id = int(raw_rp_id)
                    except (TypeError, ValueError):
                        return Response({'error': 'معرف قطعة خط السير غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
                    target_piece = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
                    if not target_piece:
                        return Response({'error': 'قطعة خط السير غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)

                units = get_model_cutting_units(model)
                if model.cutting_records.exists():
                    zero_units = []
                    if target_group is not None:
                        u = next((item for item in units if item['routing_group_id'] == target_group.pk), None)
                        if u and int(u['cut_pieces'] or 0) <= 0:
                            zero_units.append(u['name'])
                    elif target_piece is not None:
                        u = next(
                            (
                                item for item in units
                                if item['routing_piece_id'] == target_piece.pk
                                or (target_piece.group_id and item['routing_group_id'] == target_piece.group_id)
                            ),
                            None,
                        )
                        if u and int(u['cut_pieces'] or 0) <= 0:
                            zero_units.append(u['name'])
                    else:
                        for u in units:
                            if not u['is_cutting_completed'] and int(u['cut_pieces'] or 0) <= 0:
                                zero_units.append(u['name'])
                    if zero_units:
                        return Response(
                            {
                                'error': (
                                    f"لا يمكن إنهاء قص ({' / '.join(zero_units)}) لأن عدد القطع المقصوصة يساوي صفر."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                transitions = advance_pieces_after_cutting(model, group=target_group, piece=target_piece)
                if not transitions:
                    return Response(
                        {'error': 'تم إنهاء قص هذه القطع وتحويلها للمرحلة التالية مسبقاً ولا يمكن إعادة تحويلها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                parts_label = ' / '.join(t['piece_name'] for t in transitions)
                moved_parts = [t['piece_name'] for t in transitions]
                model._skip_timeline_signal = True
                model.save()
                recompute_model_part_totals(model)

                spreads_qs = model.cutting_records.select_related('routing_group', 'routing_piece').prefetch_related('color_layers').all()
                cut_records = CuttingRecordSerializer(spreads_qs, many=True).data
                total_layers = sum(int(r.get('layers_count') or 0) for r in cut_records)

                tl_notes = f"إجمالي الفرشات: {len(cut_records)} | إجمالي القطع المقصوصة: {model.total_cut_pieces or 0} قطعة | إجمالي الراقات: {total_layers} | القطع المحولة: {parts_label}"
                if notes:
                    tl_notes += f" | ملاحظات: {notes}"

                ModelTimeline.objects.create(
                    model=model,
                    stage=model.status,
                    title='إنهاء القص وتحويل القطع حسب خط السير',
                    notes=tl_notes,
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'cutting_finished',
                        'total_cut_pieces': model.total_cut_pieces or 0,
                        'target_cut_quantity': model.target_cut_quantity or 0,
                        'total_layers': total_layers,
                        'spreads_count': len(cut_records),
                        'parts_moved': moved_parts,
                        'routing_transitions': transitions,
                        'cutter_name': model.cutter_name or user_name,
                        'spreader_name': model.spreader_name or '',
                        'cutting_records': cut_records,
                        'operator_name': user_name,
                        'worker_notes': notes,
                    }
                )
            else:
                seed_part_stages_from_status(model)
                current_stages = get_part_stages(model)
                target_keys = (
                    [normalize_part_key(p) for p in requested_parts]
                    if requested_parts
                    else list(current_stages.keys())
                )
                target_keys = [key for key in target_keys if key in current_stages]
                # فقط القطع التي ما زالت فعلياً في قسم القص يمكن ترحيلها.
                cutting_keys = [key for key in target_keys if current_stages.get(key) == 'cutting']
                if not cutting_keys:
                    return Response(
                        {'error': 'تم إنهاء قص هذه القطع وتحويلها للمرحلة التالية مسبقاً ولا يمكن إعادة تحويلها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                # منع ترحيل أي قطعة بـ 0 قطع مقصوصة عند وجود فرشات مسجلة على الموديل.
                if model.cutting_records.exists():
                    zero_parts = []
                    for key in cutting_keys:
                        part_cut_total = (
                            model.cutting_records.filter(part_type=key, is_sub_cut=False)
                            .aggregate(total=models.Sum('pieces_count'))['total']
                            or 0
                        )
                        if int(part_cut_total) <= 0:
                            zero_parts.append(dict(PART_TYPE_CHOICES).get(key, key))
                    if zero_parts:
                        return Response(
                            {
                                'error': (
                                    f"لا يمكن إنهاء قص ({' / '.join(zero_parts)}) لأن عدد القطع المقصوصة يساوي صفر."
                                )
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                moved_parts = list(cutting_keys)
                advance_parts_to_stage(model, 'qc_before_print', cutting_keys)
                parts_label = ' / '.join(
                    dict(PART_TYPE_CHOICES).get(key, key) for key in moved_parts
                )
                derive_pipeline_status(model)
                model._skip_timeline_signal = True
                model.save()

                spreads_qs = model.cutting_records.prefetch_related('color_layers').all()
                cut_records = CuttingRecordSerializer(spreads_qs, many=True).data
                total_layers = sum(int(r.get('layers_count') or 0) for r in cut_records)

                tl_notes = f"إجمالي الفرشات: {len(cut_records)} | إجمالي القطع المقصوصة: {model.total_cut_pieces or 0} قطعة | إجمالي الراقات: {total_layers} | القطع المحولة: {parts_label}"
                if notes:
                    tl_notes += f" | ملاحظات: {notes}"

                ModelTimeline.objects.create(
                    model=model,
                    stage='العد قبل الطباعة',
                    title='إنهاء القص والتحويل للعد قبل الطباعة',
                    notes=tl_notes,
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'cutting_finished',
                        'total_cut_pieces': model.total_cut_pieces or 0,
                        'target_cut_quantity': model.target_cut_quantity or 0,
                        'total_layers': total_layers,
                        'spreads_count': len(cut_records),
                        'parts_moved': moved_parts or 'all',
                        'cutter_name': model.cutter_name or user_name,
                        'spreader_name': model.spreader_name or '',
                        'cutting_records': cut_records,
                        'operator_name': user_name,
                        'worker_notes': notes,
                    }
                )
        set_audit_meta(
            request,
            section='القص',
            action_type='status_change',
            target_name=model.model_code,
            details=f"إنهاء قص ({parts_label}) للموديل {model.model_code} وتحويلها للمرحلة التالية",
        )
        refreshed = self.get_queryset().get(pk=model.pk)
        return Response(ModelItemSerializer(refreshed, context={'request': request}).data)

    @action(detail=True, methods=['post'], url_path='toggle-accessories-ready')
    def toggle_accessories_ready(self, request, pk=None):
        """
        POST /api/models/<id>/toggle-accessories-ready/
        Manually confirms or revokes accessories readiness for Sewing entry.
        Guarded by confirm_accessories_ready, manage_permissions, or Sudo.
        """
        profile = getattr(request, 'user_profile', None)
        if not can_confirm_accessories_ready(profile):
            raise PermissionDenied('ليس لديك صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready)')

        model = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        actor_name = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or str(data.get('user_name') or data.get('user') or 'مستخدم النظام').strip()
            or 'مستخدم النظام'
        )

        with transaction.atomic():
            locked = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
            old_ready = bool(locked.accessories_ready_for_sewing)
            if 'ready' in data and data['ready'] is not None:
                target_ready = parse_bool_flag(data['ready'], default=not old_ready)
            else:
                target_ready = not old_ready

            if target_ready:
                locked.accessories_ready_for_sewing = True
                locked.accessories_ready_confirmed_by = actor_name[:150]
                locked.accessories_ready_confirmed_at = timezone.now()
                locked.entered_sewing_without_accessories_confirmation = False
                update_fields = [
                    'accessories_ready_for_sewing',
                    'accessories_ready_confirmed_by',
                    'accessories_ready_confirmed_at',
                    'entered_sewing_without_accessories_confirmation',
                    'updated_at',
                ]
            else:
                locked.accessories_ready_for_sewing = False
                locked.accessories_ready_confirmed_by = ''
                locked.accessories_ready_confirmed_at = None
                update_fields = [
                    'accessories_ready_for_sewing',
                    'accessories_ready_confirmed_by',
                    'accessories_ready_confirmed_at',
                    'updated_at',
                ]

            locked._skip_timeline_signal = True
            locked.save(update_fields=update_fields)

        action_label = (
            f'تأكيد جاهزية إكسسوارات الموديل {locked.model_code} للمكن'
            if target_ready
            else f'إلغاء تأكيد جاهزية إكسسوارات الموديل {locked.model_code} للمكن'
        )
        set_audit_meta(
            request,
            section='مخزن الإكسسوارات',
            action_type='status_change',
            target_name=locked.model_code,
            details=f'{action_label} بواسطة {actor_name}',
            changes=[
                {
                    'field': 'accessories_ready_for_sewing',
                    'label': 'جاهزية الإكسسوارات للمكن',
                    'old': 'جاهز ومؤكد' if old_ready else 'غير مؤكد',
                    'new': 'جاهز ومؤكد' if target_ready else 'غير مؤكد',
                }
            ],
            include_sudo=True,
        )
        bump_cache_version('state', 'notifications')
        refreshed = self.get_queryset().get(pk=locked.pk)
        return Response(ModelItemSerializer(refreshed, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def dispatch_to_sewing(self, request, pk=None):
        model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        can_sewing_notes = True if not profile else profile.has_perm('can_add_sewing_notes')
        can_edit_cost = can_edit_department_prices(profile, 'edit_sewing_prices')

        workshop_name = request.data.get('workshop_name') or request.data.get('workshopName')
        try:
            raw_pieces = request.data.get('pieces_count')
            if raw_pieces in (None, ''):
                raw_pieces = request.data.get('piecesCount')
            pieces_count = int(parse_finite_float(raw_pieces, 'عدد القطع', default=0.0, minimum=0.0))
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        expected_date = request.data.get('expected_delivery_date') or request.data.get('expectedDeliveryDate')
        if expected_date and not isinstance(expected_date, date):
            expected_date = parse_date(str(expected_date)[:10])
        notes = (request.data.get('notes', '') or '') if can_sewing_notes else ''
        user = request.data.get('user') or request.data.get('user_name') or 'مدير الإنتاج'
        piece_type = request.data.get('piece_type') or request.data.get('pieceType') or 'shirt'
        piece_label = request.data.get('piece_label') or request.data.get('pieceLabel')
        raw_rg_id = request.data.get('routing_group_id') if 'routing_group_id' in request.data else request.data.get('routingGroupId')
        raw_rp_id = request.data.get('routing_piece_id') if 'routing_piece_id' in request.data else request.data.get('routingPieceId')
        routing_group_id = None
        routing_piece_id = None
        try:
            if raw_rg_id not in (None, ''):
                routing_group_id = int(raw_rg_id)
                if routing_group_id <= 0:
                    raise ValueError('معرف مجموعة خط السير غير صالح.')
            if raw_rp_id not in (None, ''):
                routing_piece_id = int(raw_rp_id)
                if routing_piece_id <= 0:
                    raise ValueError('معرف قطعة خط السير غير صالح.')
        except (TypeError, ValueError) as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        client_id = request.data.get('id') or request.data.get('client_id') or request.data.get('request_id')
        allow_over_limit = parse_bool_flag(
            request.data.get('allow_over_limit')
            if 'allow_over_limit' in request.data
            else request.data.get('allowOverLimit'),
            default=False,
        )

        # حقول السعر: تُتجاهل تماماً على الإنشاء لغير المصرح لهم، ويُرفض التعديل الصريح بـ 403.
        has_cost_payload = any(
            key in request.data for key in ('cost_per_piece', 'costPerPiece', 'total_cost', 'totalCost')
        )
        if has_cost_payload and not can_edit_cost:
            raise PermissionDenied('ليس لديك صلاحية تعديل أسعار ورش المكن والخياطة')
        cost_per_piece = 0.0
        total_cost = None
        if can_edit_cost:
            cost_per_piece = request.data.get('cost_per_piece')
            if cost_per_piece in (None, ''):
                cost_per_piece = request.data.get('costPerPiece') or 0
            total_cost = request.data.get('total_cost')
            if total_cost in (None, ''):
                total_cost = request.data.get('totalCost')

        if not workshop_name or not expected_date or pieces_count <= 0:
            return Response(
                {'error': 'اسم الورشة وتاريخ الاستلام المتوقع والقطع المسلمة مطلوبة'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            assert_model_not_blocked_for_stage(
                model,
                'sewing',
                routing_piece_id=routing_piece_id,
                routing_group_id=routing_group_id,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)

        # Manual Accessories Readiness Soft-Gate (Legacy + Dynamic Visual Routing)
        gate_check = check_accessories_readiness_gate(model, request.data)
        if not gate_check['allowed']:
            return Response(gate_check['payload'], status=status.HTTP_409_CONFLICT)

        if client_id:
            existing_disp = SewingDispatch.objects.select_related('model', 'routing_group', 'routing_piece').filter(client_id=str(client_id)).first()
            if existing_disp:
                return Response(
                    SewingDispatchSerializer(existing_disp, context={'request': request}).data,
                    status=status.HTTP_200_OK,
                )

        try:
            disp = dispatch_model_to_sewing_service(
                get_ext_id(model), workshop_name, pieces_count, expected_date, notes, user, piece_type,
                piece_label, client_id=client_id, cost_per_piece=cost_per_piece, total_cost=total_cost,
                workshop=resolve_workshop_link(request.data, workshop_name),
                allow_over_limit=allow_over_limit,
                routing_group_id=routing_group_id,
                routing_piece_id=routing_piece_id,
            )
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if gate_check.get('overridden'):
            record_accessories_gate_override(
                model.pk,
                actor_profile=profile,
                actor_name=user,
                workshop_name=workshop_name,
                reason=gate_check.get('reason', ''),
                request=request,
            )
        over_meta = getattr(disp, '_over_limit_meta', None)
        if over_meta:
            set_audit_meta(
                request,
                section='المكن',
                action_type='create',
                target_name=f'{model.model_code} - {disp.workshop_name}',
                details=(
                    f"إرسال تشغيلة مكن [{disp.piece_label or disp.piece_type}] لموديل {model.model_code} "
                    f"إلى ورشة {disp.workshop_name} بعدد {pieces_count} قطعة "
                    f"(تجاوز العدد المقصوص بمقدار +{over_meta['over_by']} قطعة بتأكيد إضافي من المستخدم — "
                    f"المقصوص: {over_meta['part_cut']}، المتاح قبل الإرسال: {over_meta['remaining_allowed']})"
                ),
                changes=[
                    {'field': 'pieces_count', 'label': 'عدد القطع المرسلة للمكن', 'old': str(over_meta['remaining_allowed']), 'new': str(pieces_count)},
                    {'field': 'allow_over_limit', 'label': 'تجاوز الحد المقصوص', 'old': str(over_meta['part_cut']), 'new': f"+{over_meta['over_by']} قطعة (إجمالي {over_meta['new_total_sent']})"},
                ],
            )
        else:
            set_audit_meta(
                request,
                section='المكن',
                action_type='create',
                target_name=f'{model.model_code} - {disp.workshop_name}',
                details=(
                    f"إرسال تشغيلة مكن [{disp.piece_label or disp.piece_type}] لموديل {model.model_code} "
                    f"إلى ورشة {disp.workshop_name} بعدد {pieces_count} قطعة"
                ),
            )
        log_price_change(
            request, 'قسم المكن والخياطة',
            f'{model.model_code} - {disp.workshop_name}',
            'سعر تشغيل القطعة', disp.cost_per_piece,
        )
        try:
            from .views_chat import emit_chat_bot_alert
            emit_chat_bot_alert(
                'stage_ready',
                f"🧵 انتقال لمرحلة المكن: تم إرسال {pieces_count} قطعة ({disp.piece_label or disp.piece_type}) من الموديل {model.model_code} إلى ورشة ({disp.workshop_name}).",
                model_item=model,
            )
        except Exception:
            pass
        disp = SewingDispatch.objects.select_related('model', 'routing_group', 'routing_piece').get(pk=disp.pk)
        return Response(SewingDispatchSerializer(disp, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def record_qc_count(self, request, pk=None):
        model = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        stage = str(data.get('stage') or 'before_print').strip() or 'before_print'
        raw_notes = str(data.get('notes') or data.get('defectNotes') or '').strip()

        profile = getattr(request, 'user_profile', None)
        can_write_notes = True
        if profile:
            if stage == 'before_print' and not profile.has_perm('can_add_qc_before_print_notes'):
                can_write_notes = False
            elif stage in ('after_print', 'after_sewing') and not profile.has_perm('can_add_qc_after_print_notes'):
                can_write_notes = False
        if not can_write_notes:
            raw_notes = ''

        notes = raw_notes
        advance_raw = data.get('advanceStage')
        if advance_raw is None:
            advance_raw = data.get('advance_stage', True)
        advance_stage = parse_bool_flag(advance_raw, default=True)
        user = str(data.get('user') or data.get('user_name') or 'مراقب الجودة').strip() or 'مراقب الجودة'
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        raw_rg_id = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp_id = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        raw_step_idx = data.get('routing_step_index') if 'routing_step_index' in data else data.get('routingStepIndex')
        raw_cycle = data.get('cycle_number') if 'cycle_number' in data else data.get('cycleNumber')

        routing_group = None
        routing_piece = None
        routing_step_index = None
        cycle_number = 1
        if raw_rg_id not in (None, '') or raw_rp_id not in (None, ''):
            try:
                rg_id = int(raw_rg_id) if raw_rg_id not in (None, '') else None
                rp_id = int(raw_rp_id) if raw_rp_id not in (None, '') else None
                step_idx = int(raw_step_idx) if raw_step_idx not in (None, '') else None
                cycle_val = int(raw_cycle) if raw_cycle not in (None, '') else None
            except (TypeError, ValueError):
                return Response({'detail': 'معاملات قطعة خط السير غير صالحة.'}, status=status.HTTP_400_BAD_REQUEST)
            req_stage_key = QC_STAGE_TO_ROUTING_KEY.get(stage, stage)
            if rg_id is not None:
                routing_group = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
                if not routing_group:
                    return Response({'detail': 'مجموعة خط السير المحددة غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                grp_pieces = list(
                    ModelRoutingPiece.objects.filter(model_item=model, group_id=routing_group.pk)
                    .prefetch_related('steps')
                    .order_by('sort_order', 'id')
                )
                if not grp_pieces:
                    return Response({'detail': 'المجموعة المحددة لا تحتوي على قطع في خط السير.'}, status=status.HTTP_400_BAD_REQUEST)
                if rp_id is not None:
                    routing_piece = next((p for p in grp_pieces if p.pk == rp_id), None)
                if routing_piece is None:
                    routing_piece = next(
                        (
                            p for p in grp_pieces
                            if (st := get_piece_current_step(p)) is not None and st.stage_key == req_stage_key
                        ),
                        grp_pieces[0],
                    )
            else:
                routing_piece = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
                if not routing_piece:
                    return Response({'detail': 'قطعة خط السير المحددة غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                if stage == 'after_sewing' and routing_piece.group_id:
                    routing_group = ModelRoutingGroup.objects.filter(
                        pk=routing_piece.group_id, model_item=model
                    ).first()
            steps = get_piece_ordered_steps(routing_piece)
            matched_step = None
            if step_idx is not None:
                matched_step = next((s for s in steps if int(s.step_index) == step_idx), None)
            else:
                cur_step = get_piece_current_step(routing_piece, steps=steps)
                if cur_step is not None and cur_step.stage_key == req_stage_key:
                    matched_step = cur_step
                else:
                    cur_idx = int(routing_piece.current_step_index or 1)
                    cands = [s for s in steps if s.stage_key == req_stage_key and int(s.step_index) <= cur_idx]
                    matched_step = cands[-1] if cands else next((s for s in steps if s.stage_key == req_stage_key), None)
            routing_step_index = int(matched_step.step_index) if matched_step is not None else (step_idx or int(routing_piece.current_step_index or 1))
            cycle_number = max(1, int(cycle_val if cycle_val is not None else (matched_step.cycle_number if matched_step is not None else 1)))

        if routing_piece is not None:
            if stage == 'after_sewing' and routing_group is not None:
                pieces_cut_ref = get_routing_group_expected_quantity(routing_group, 'qc_after_sewing')
            else:
                pieces_cut_ref = get_routing_piece_expected_quantity(routing_piece, routing_step_index)
            if routing_piece.group_id:
                grp = ModelRoutingGroup.objects.filter(pk=routing_piece.group_id).only('garment_type', 'name').first()
                if grp and grp.garment_type in PART_TYPE_KEYS:
                    default_part_type = grp.garment_type
                else:
                    default_part_type = normalize_part_key(grp.name if grp else routing_piece.name)
            else:
                default_part_type = normalize_part_key(routing_piece.name)
        else:
            pieces_cut_ref = int(model.total_cut_pieces or model.target_cut_quantity or 0)
            model_default_part = (get_model_parts(model) or ['shirt'])[0]
            default_part_type = normalize_part_key(data.get('part_type') or data.get('partType') or model_default_part)

        matrix_entries = data.get('matrix_entries')
        if matrix_entries is None:
            matrix_entries = data.get('matrixEntries')
        if matrix_entries is not None and not isinstance(matrix_entries, list):
            return Response(
                {'detail': 'صيغة بيانات مصفوفة الفرز غير صالحة'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        parsed_matrix = []
        fallback_payload = None
        try:
            if isinstance(matrix_entries, list) and len(matrix_entries) > 0:
                for entry in matrix_entries:
                    if not isinstance(entry, dict):
                        continue
                    c_name = str(entry.get('color_name') or entry.get('colorName') or '').strip()
                    sz = str(entry.get('size') or '').strip()
                    if not c_name and not sz:
                        continue
                    raw_good = entry.get('good_qty')
                    if raw_good is None or raw_good == '':
                        raw_good = entry.get('goodQty')
                    if raw_good is None or raw_good == '':
                        raw_good = entry.get('counted_pieces')
                    raw_defect = entry.get('defect_qty')
                    if raw_defect is None or raw_defect == '':
                        raw_defect = entry.get('defectQty')
                    if raw_defect is None or raw_defect == '':
                        raw_defect = entry.get('defect_pieces')
                    g_qty = parse_qc_nonneg_int(raw_good, f'الكمية السليمة ({c_name or sz})', default=0)
                    d_qty = parse_qc_nonneg_int(raw_defect, f'الكمية التالفة ({c_name or sz})', default=0)
                    cell_notes = (
                        str(entry.get('notes') or entry.get('defect_notes') or notes or '').strip()
                        if can_write_notes else ''
                    )
                    entry_part = normalize_part_key(
                        entry.get('part_type') or entry.get('partType') or default_part_type
                    )
                    parsed_matrix.append({
                        'part_type': entry_part,
                        'color_name': c_name,
                        'size': sz,
                        'good_qty': g_qty,
                        'defect_qty': d_qty,
                        'notes': cell_notes,
                        'client_id': entry.get('id') or entry.get('client_id'),
                    })
            else:
                raw_counted = data.get('counted_pieces')
                if raw_counted is None or raw_counted == '':
                    raw_counted = data.get('piecesCounted')
                if raw_counted is None or raw_counted == '':
                    raw_counted = data.get('counted')
                raw_defects = data.get('defect_pieces')
                if raw_defects is None or raw_defects == '':
                    raw_defects = data.get('defectQty')
                counted_val = parse_qc_nonneg_int(raw_counted, 'عدد القطع السليمة', default=0)
                defects_val = parse_qc_nonneg_int(raw_defects, 'عدد القطع التالفة', default=0)
                c_name = str(data.get('color_name') or data.get('colorName') or model.model_type or 'الأساسي').strip()
                sz = str(data.get('size') or '').strip()
                fallback_payload = {
                    'part_type': default_part_type,
                    'color_name': c_name,
                    'size': sz,
                    'good_qty': counted_val,
                    'defect_qty': defects_val,
                    'notes': notes,
                    'client_id': data.get('qc_id'),
                }
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        touched_parts = (
            sorted({item['part_type'] for item in parsed_matrix})
            if parsed_matrix
            else [default_part_type]
        )

        saved_by_id = {}
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update().get(pk=model.pk)
                if routing_piece is not None and (model.routing_mode or 'legacy') == 'custom':
                    validate_qc_stage_progression(
                        model,
                        stage,
                        touched_parts,
                        routing_piece=routing_piece,
                        routing_step_index=routing_step_index,
                    )
                else:
                    # Legacy models keep working: seed per-part stages before validation.
                    seed_part_stages_from_status(model)
                    validate_qc_stage_progression(model, stage, touched_parts)

                if parsed_matrix:
                    for item in parsed_matrix:
                        rec = upsert_qc_record(
                            model,
                            stage=stage,
                            part_type=default_part_type if routing_piece is not None else item['part_type'],
                            color_name=item['color_name'],
                            size=item['size'],
                            pieces_cut=pieces_cut_ref,
                            good_qty=item['good_qty'],
                            defect_qty=item['defect_qty'],
                            notes=item['notes'],
                            can_write_notes=can_write_notes,
                            checked_by=user,
                            created_at_str=now_str,
                            client_id=item['client_id'],
                            routing_piece=routing_piece,
                            routing_step_index=routing_step_index,
                            cycle_number=cycle_number,
                        )
                        saved_by_id[rec.pk] = rec

                    if routing_piece is not None:
                        stage_qs = QCRecord.objects.filter(
                            model=model,
                            stage=stage,
                            routing_piece=routing_piece,
                            routing_step_index=routing_step_index,
                            cycle_number=cycle_number,
                        )
                    else:
                        stage_qs = QCRecord.objects.filter(model=model, stage=stage, routing_piece__isnull=True)
                    counted = sum(int(r.counted_pieces or 0) for r in stage_qs)
                    defects = sum(int(r.defect_pieces or 0) for r in stage_qs)
                elif fallback_payload is not None:
                    qc_rec = upsert_qc_record(
                        model,
                        stage=stage,
                        part_type=fallback_payload['part_type'],
                        color_name=fallback_payload['color_name'],
                        size=fallback_payload['size'],
                        pieces_cut=pieces_cut_ref,
                        good_qty=fallback_payload['good_qty'],
                        defect_qty=fallback_payload['defect_qty'],
                        notes=fallback_payload['notes'],
                        can_write_notes=can_write_notes,
                        checked_by=user,
                        created_at_str=now_str,
                        client_id=fallback_payload['client_id'],
                        routing_piece=routing_piece,
                        routing_step_index=routing_step_index,
                        cycle_number=cycle_number,
                    )
                    saved_by_id[qc_rec.pk] = qc_rec
                    counted = fallback_payload['good_qty']
                    defects = fallback_payload['defect_qty']
                else:
                    if routing_piece is not None:
                        stage_qs = QCRecord.objects.filter(
                            model=model,
                            stage=stage,
                            routing_piece=routing_piece,
                            routing_step_index=routing_step_index,
                            cycle_number=cycle_number,
                        )
                    else:
                        stage_qs = QCRecord.objects.filter(model=model, stage=stage, routing_piece__isnull=True)
                    counted = sum(int(r.counted_pieces or 0) for r in stage_qs)
                    defects = sum(int(r.defect_pieces or 0) for r in stage_qs)

                saved_records = list(saved_by_id.values())

                matrix_snapshot = [
                    {
                        'part_type': r.part_type or 'shirt',
                        'color_name': r.color_name,
                        'size': r.size,
                        'good_qty': int(r.counted_pieces or 0),
                        'defect_qty': int(r.defect_pieces or 0),
                    }
                    for r in saved_records
                ]

                if routing_piece is not None and (model.routing_mode or 'legacy') == 'custom':
                    effective_cut_ref = pieces_cut_ref
                else:
                    # Each QC stage advances only the part(s) actually counted. The coarse
                    # model status is then derived from the least advanced part.
                    advanced_parts = sorted({r.part_type for r in saved_records if r.part_type}) or [default_part_type]
                    stage_part_cut_total = 0
                    for pkey in sorted({r.part_type for r in QCRecord.objects.filter(model=model, stage=stage) if r.part_type}) or advanced_parts:
                        part_cut_attr = {
                            'shirt': int(model.cut_shirt_pieces or 0),
                            'pants': int(model.cut_pants_pieces or 0),
                            'jacket': int(model.cut_jacket_pieces or 0),
                        }.get(pkey, 0)
                        stage_part_cut_total += part_cut_attr
                    effective_cut_ref = stage_part_cut_total if stage_part_cut_total > 0 else pieces_cut_ref

                qc_details = {
                    'phase_type': f'qc_{stage}',
                    'record_id': get_ext_id(saved_records[0]) if saved_records else '',
                    'qc_stage': stage,
                    'routing_piece_id': routing_piece.pk if routing_piece is not None else None,
                    'routing_piece_name': routing_piece.name if routing_piece is not None else '',
                    'routing_step_index': routing_step_index,
                    'cycle_number': cycle_number,
                    'pieces_cut': effective_cut_ref,
                    'counted_pieces': int(counted),
                    'defect_pieces': int(defects),
                    'deficit': max(0, effective_cut_ref - int(counted)),
                    'matrix_entries': matrix_snapshot,
                    'inspector_name': user,
                    'operator_name': user,
                    'worker_notes': notes,
                }
                if advance_stage:
                    if routing_piece is not None and (model.routing_mode or 'legacy') == 'custom':
                        if stage == 'after_sewing' and routing_group is not None:
                            advance_routing_group_stage(model, routing_group.pk, 'qc_after_sewing')
                        else:
                            advance_routing_piece(
                                routing_piece,
                                QC_STAGE_TO_ROUTING_KEY.get(stage, stage),
                                completed_step_index=routing_step_index,
                            )
                        sync_custom_model_status(model, save=False)
                    else:
                        next_stage = {
                            'before_print': 'printing',
                            'after_print': 'sewing',
                            'after_sewing': 'finishing',
                        }.get(stage)
                        if next_stage:
                            for part in advanced_parts:
                                advance_parts_to_stage(model, next_stage, [part])
                            derive_pipeline_status(model)

                if stage == 'before_print':
                    model.count_before_print = counted
                    tl_text = f"مصفوفة الفرز قبل الطباعة — إجمالي السليم: {counted} | إجمالي التالف: {defects} {'-> تحويل للمطابع والتطريز' if advance_stage else ''}"
                    if notes:
                        tl_text += f" | ملاحظات: {notes}"
                    ModelTimeline.objects.create(
                        model=model,
                        stage="العد قبل الطباعة",
                        title="إتمام العد والفرز قبل الطباعة (جدول الألوان والمقاسات)",
                        notes=tl_text,
                        user=user,
                        timestamp_str=now_str,
                        details=qc_details,
                    )
                elif stage == 'after_print':
                    model.count_after_print = counted
                    tl_text = f"مصفوفة الفرز بعد الطباعة — إجمالي السليم: {counted} قطعة | إجمالي التالف: {defects} {'-> تحويل لقسم المكن' if advance_stage else ''}"
                    if notes:
                        tl_text += f" | ملاحظات: {notes}"
                    ModelTimeline.objects.create(
                        model=model,
                        stage="العد بعد الطباعة",
                        title="إتمام العد والفرز بعد الطباعة (جدول الألوان والمقاسات)",
                        notes=tl_text,
                        user=user,
                        timestamp_str=now_str,
                        details=qc_details,
                    )
                elif stage == 'after_sewing':
                    model.count_after_sewing = counted
                    tl_text = f"مصفوفة الفحص النهائي بعد المكن — إجمالي السليم: {counted} قطعة | إجمالي التالف: {defects} {'-> تحويل لقسم التشطيب' if advance_stage else ''}"
                    if notes:
                        tl_text += f" | ملاحظات: {notes}"
                    ModelTimeline.objects.create(
                        model=model,
                        stage="العد بعد المكن",
                        title="إتمام العد النهائي بعد المكن (جدول الألوان والمقاسات)",
                        notes=tl_text,
                        user=user,
                        timestamp_str=now_str,
                        details=qc_details,
                    )

                model._skip_timeline_signal = True
                model.save(update_fields=[
                    'status', 'part_stages',
                    'count_before_print', 'count_after_print', 'count_after_sewing',
                    'updated_at',
                ])
                recompute_model_part_totals(model)
        except (ValueError, ValidationError, IntegrityError) as exc:
            return Response(
                {'detail': format_validation_error(exc, 'تعذر تسجيل واعتماد بيانات الفرز')},
                status=status.HTTP_400_BAD_REQUEST,
            )

        stage_label = QC_STAGE_ARABIC_LABELS.get(stage, stage)
        set_audit_meta(
            request,
            section='العد والجودة',
            action_type='status_change' if advance_stage else 'update',
            target_name=model.model_code,
            details=(
                f"اعتماد وترحيل ({stage_label}) للموديل {model.model_code}: سليم {counted}، تالف {defects}"
                if advance_stage
                else f"تسجيل ({stage_label}) للموديل {model.model_code}: سليم {counted}، تالف {defects}"
            ),
            changes=[
                {'field': 'stage', 'label': 'المرحلة', 'old': '—', 'new': stage_label},
                {'field': 'counted_pieces', 'label': 'إجمالي السليم', 'old': '—', 'new': str(counted)},
                {'field': 'defect_pieces', 'label': 'إجمالي التالف', 'old': '—', 'new': str(defects)},
            ],
        )

        # Only return the parts touched by this request so the client never duplicates
        # records belonging to the other garment parts.
        if defects > 0:
            try:
                from .views_chat import emit_chat_bot_alert
                emit_chat_bot_alert(
                    'shortages',
                    f"⚠️ تنبيه عجز وهوالك في الفرز ({stage_label}) للموديل {model.model_code}: تم تسجيل {defects} قطعة تالفة/عجز مقابل {counted} قطعة سليمة.",
                    model_item=model,
                )
            except Exception:
                pass
        if routing_piece is not None:
            all_model_qc = QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group').filter(
                model=model,
                stage=stage,
                routing_piece=routing_piece,
                routing_step_index=routing_step_index,
                cycle_number=cycle_number,
            )
        else:
            affected_parts = {r.part_type for r in saved_records if r.part_type} or {default_part_type}
            all_model_qc = QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group').filter(
                model=model, stage=stage, part_type__in=affected_parts, routing_piece__isnull=True
            )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        first_saved = (
            QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group')
            .filter(pk=saved_records[0].pk)
            .first()
            if saved_records else None
        )
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'qcRecord': QCRecordSerializer(first_saved).data if first_saved else None,
            'qcRecords': QCRecordSerializer(all_model_qc, many=True).data,
        })

    @action(detail=True, methods=['post'])
    def finish_qc_approval(self, request, pk=None):
        model = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        user_name = str(data.get('user_name') or data.get('user') or 'مراقب الجودة').strip() or 'مراقب الجودة'
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update().get(pk=model.pk)
                validate_qc_stage_progression(model, 'before_print', get_model_parts(model))
                advance_parts_to_stage(model, 'printing')
                derive_pipeline_status(model)
                model._skip_timeline_signal = True
                model.save(update_fields=['status', 'part_stages', 'updated_at'])
                ModelTimeline.objects.create(
                    model=model,
                    stage='المطابع والتطريز',
                    title='الاعتماد وجاهزية الإرسال للمطابع',
                    notes='تم اعتماد نتائج الفرز وأصبح الموديل جاهزاً للتسليم للمطابع',
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'qc_approved',
                        'count_before_print': int(model.count_before_print or model.total_cut_pieces or 0),
                        'operator_name': user_name,
                    }
                )
        except (ValueError, ValidationError, IntegrityError) as exc:
            return Response(
                {'detail': format_validation_error(exc, 'تعذر اعتماد نتائج الفرز')},
                status=status.HTTP_400_BAD_REQUEST,
            )
        set_audit_meta(
            request,
            section='العد والجودة',
            action_type='status_change',
            target_name=model.model_code,
            details=f"اعتماد الفرز وجاهزية الإرسال للمطابع للموديل {model.model_code}",
        )
        try:
            from .views_chat import emit_chat_bot_alert
            emit_chat_bot_alert(
                'stage_ready',
                f"🚀 جاهز للمطابع: تم اعتماد الفرز للموديل {model.model_code} وأصبح جاهزاً للتسليم للمطبعة.",
                model_item=model,
            )
        except Exception:
            pass
        return Response(ModelItemSerializer(model, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def finish_sewing(self, request, pk=None):
        target_model = self.get_object()
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        notes = request.data.get('notes') or ''
        user_name = request.data.get('user') or request.data.get('user_name') or 'مسؤول قسم المكن'
        raw_rg_id = request.data.get('routing_group_id') if 'routing_group_id' in request.data else request.data.get('routingGroupId')
        raw_rp_id = request.data.get('routing_piece_id') if 'routing_piece_id' in request.data else request.data.get('routingPieceId')
        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=target_model.pk)
            if (model.routing_mode or 'legacy') == 'custom':
                advanced_any = False
                if raw_rg_id not in (None, ''):
                    transitions = advance_routing_group_stage(model, int(raw_rg_id), 'sewing')
                    advanced_any = bool(transitions)
                elif raw_rp_id not in (None, ''):
                    res = advance_routing_piece(int(raw_rp_id), 'sewing')
                    advanced_any = bool(res.get('advanced'))
                else:
                    units_info = get_sewing_ready_units(model)
                    for u in (units_info.get('ready_units') or []) + (units_info.get('in_sewing_units') or []):
                        if u.get('routing_group_id'):
                            if advance_routing_group_stage(model, u['routing_group_id'], 'sewing'):
                                advanced_any = True
                        elif u.get('routing_piece_id'):
                            if advance_routing_piece(u['routing_piece_id'], 'sewing').get('advanced'):
                                advanced_any = True
                if not advanced_any:
                    return Response(
                        {'detail': 'لا توجد مجموعات أو قطع مكتملة في مرحلة المكن حالياً لإنهاء خياطتها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                sync_custom_model_status(model, save=False)
                model._skip_timeline_signal = True
                model.save()
            else:
                seed_part_stages_from_status(model)
                stages = get_part_stages(model)
                sewing_parts = [k for k, v in stages.items() if v == 'sewing']
                if not sewing_parts:
                    return Response(
                        {'detail': 'لا توجد قطع في مرحلة المكن حالياً لإنهاء خياطتها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                advance_parts_to_stage(model, 'qc_after_sewing', sewing_parts)
                derive_pipeline_status(model)
                model._skip_timeline_signal = True
                model.save()
            ModelTimeline.objects.create(
                model=model,
                stage="العد بعد المكن",
                title="إتمام مرحلة الخياطة والمكن",
                notes=f"تم إنهاء الخياطة وتوجيه الموديل للعد النهائي بعد المكن. {notes}",
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'sewing_finished',
                    'sewing_workshop': model.sewing_workshop or '',
                    'sewing_pieces_count': model.sewing_pieces_count or 0,
                    'operator_name': user_name,
                    'worker_notes': notes,
                }
            )
        set_audit_meta(
            request,
            section='المكن والخياطة',
            action_type='status_change',
            target_name=model.model_code,
            details=f"إنهاء مرحلة الخياطة والمكن للموديل {model.model_code} وتحويله للعد بعد المكن",
        )
        refreshed = self.get_queryset().get(pk=model.pk)
        return Response(ModelItemSerializer(refreshed, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def finish_qc_to_production(self, request, pk=None):
        model = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        notes = str(data.get('notes') or '').strip()
        user_name = str(data.get('user_name') or data.get('user') or 'مراقب الجودة').strip() or 'مراقب الجودة'
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update().get(pk=model.pk)
                validate_qc_stage_progression(model, 'after_sewing', get_model_parts(model))
                set_all_part_stages(model, 'completed', save=False)
                model.status = 'مخزن الإنتاج التام'
                model._skip_timeline_signal = True
                model.save(update_fields=['status', 'part_stages', 'updated_at'])
                ModelTimeline.objects.create(
                    model=model,
                    stage='مخزن الإنتاج التام',
                    title='الاعتماد النهائي ودخول مخزن الإنتاج التام',
                    notes=f"تم الفحص النهائي بنجاح ودخول البضاعة الجاهزة إلى مخزن الإنتاج. {notes}".strip(),
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'production_warehouse',
                        'count_after_sewing': int(model.count_after_sewing or 0),
                        'operator_name': user_name,
                        'worker_notes': notes,
                    }
                )
        except (ValueError, ValidationError, IntegrityError) as exc:
            return Response(
                {'detail': format_validation_error(exc, 'تعذر اعتماد التحويل لمخزن الإنتاج التام')},
                status=status.HTTP_400_BAD_REQUEST,
            )
        set_audit_meta(
            request,
            section='العد والجودة',
            action_type='status_change',
            target_name=model.model_code,
            details=f"الاعتماد النهائي ودخول مخزن الإنتاج التام للموديل {model.model_code}",
        )
        return Response(ModelItemSerializer(model, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def receive_from_print(self, request, pk=None):
        target_model = self.get_object()
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        user_name = request.data.get('user') or 'أمين المخزن'
        raw_rp_id = request.data.get('routing_piece_id') if 'routing_piece_id' in request.data else request.data.get('routingPieceId')
        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=target_model.pk)
            if (model.routing_mode or 'legacy') == 'custom':
                pieces_qs = ModelRoutingPiece.objects.select_for_update().filter(model_item=model)
                if raw_rp_id not in (None, ''):
                    try:
                        pieces_qs = pieces_qs.filter(pk=int(raw_rp_id))
                    except (TypeError, ValueError):
                        return Response({'detail': 'معرف قطعة خط السير غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
                advanced_any = False
                for rp in list(pieces_qs):
                    res = advance_routing_piece(rp, 'printing')
                    if res.get('advanced'):
                        advanced_any = True
                if not advanced_any:
                    return Response(
                        {'detail': 'لا توجد قطع في مرحلة المطابع والتطريز حالياً لاستلامها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                sync_custom_model_status(model, save=False)
                model._skip_timeline_signal = True
                model.save()
            else:
                seed_part_stages_from_status(model)
                stages = get_part_stages(model)
                printing_parts = [k for k, v in stages.items() if v == 'printing']
                if not printing_parts:
                    return Response(
                        {'detail': 'لا توجد قطع في مرحلة المطابع والتطريز حالياً لاستلامها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                advance_parts_to_stage(model, 'qc_after_print', printing_parts)
                derive_pipeline_status(model)
                model._skip_timeline_signal = True
                model.save()
            ModelTimeline.objects.create(
                model=model,
                stage="استلام من المطبعة",
                title="استلام الموديل من المطبعة",
                notes=f"تم استلام الموديل من مطبعة {model.print_house} وتوجيهه للعد بعد الطباعة",
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'printing_receive',
                    'print_house': model.print_house or '',
                    'operator_name': user_name,
                }
            )
        set_audit_meta(
            request,
            section='المطابع والتطريز',
            action_type='status_change',
            target_name=model.model_code,
            details=f"استلام الموديل {model.model_code} من المطبعة وتوجيهه للعد بعد الطباعة",
        )
        refreshed = self.get_queryset().get(pk=model.pk)
        return Response(ModelItemSerializer(refreshed, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def add_timeline(self, request, pk=None):
        model = self.get_object()
        data = request.data
        profile = getattr(request, 'user_profile', None)
        if profile and not is_sudo_account(profile):
            actor_name = profile.real_name or profile.username
        else:
            actor_name = data.get('user_name') or data.get('user') or 'النظام'
        tl = ModelTimeline.objects.create(
            client_id=data.get('id'),
            model=model,
            stage=data.get('stage') or model.status,
            title=data.get('title') or data.get('stage') or '',
            notes=data.get('description') or data.get('notes') or '',
            user=actor_name,
            timestamp_str=data.get('timestamp') or timezone.now().strftime('%Y-%m-%d %H:%M'),
            details=data.get('details') if isinstance(data.get('details'), dict) else {},
        )
        set_audit_meta(
            request,
            section='التصميم',
            action_type='create',
            target_name=model.model_code,
            details=f"أضاف ملاحظة زمنية للموديل {model.model_code} ({tl.stage or model.status})",
        )
        return Response(
            ModelTimelineSerializer(tl, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    # ------------------------------------------------------------------
    # Assembly & Packaging (الأسمبلي والأمبالاج)
    # ------------------------------------------------------------------

    @action(detail=True, methods=['get'])
    def packaging_requirement(self, request, pk=None):
        """Returns (creating lazily) the packaging requirement record of the model."""
        model = self.get_object()
        requirement = get_or_create_packaging_requirement(model)
        return Response({
            'packagingRequirement': PackagingRequirementSerializer(requirement).data,
            'readiness': packaging_requirement_summary(model),
        })

    @action(detail=True, methods=['post'])
    def set_packaging_step(self, request, pk=None):
        """Sets one of the four packaging requirement dates (photo / cards)."""
        model = self.get_object()
        data = request.data or {}
        step = str(data.get('step') or '').strip()
        step_date = data.get('date') or data.get('step_date') or data.get('stepDate')
        notes = data.get('notes') or ''
        user_name = data.get('user_name') or data.get('user') or 'مسؤول الأمبالاج'
        sent_qty = data.get('sent_qty') if data.get('sent_qty') is not None else data.get('sentQty')
        received_qty = data.get('received_qty') if data.get('received_qty') is not None else data.get('receivedQty')
        try:
            requirement = set_packaging_step_service(
                model, step, step_date=step_date, notes=notes, user_name=user_name,
                sent_qty=sent_qty, received_qty=received_qty,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        step_labels = {
            'sent_to_photo': 'إرسال للتصوير',
            'received_from_photo': 'استلام من التصوير',
            'sent_to_print_cards': 'إرسال الكروت للطباعة',
            'received_printed_cards': 'استلام الكروت المطبوعة',
            'photo_sent': 'إرسال للتصوير',
            'photo_received': 'استلام من التصوير',
            'cards_sent': 'إرسال الكروت للطباعة',
            'cards_received': 'استلام الكروت المطبوعة',
        }
        step_label = step_labels.get(step, step)
        step_changes = [{'field': step, 'label': step_label, 'old': '—', 'new': str(step_date or 'تم التحديث')}]
        if sent_qty is not None:
            step_changes.append({'field': 'sent_qty', 'label': 'الكمية المرسلة', 'old': '—', 'new': str(sent_qty)})
        if received_qty is not None:
            step_changes.append({'field': 'received_qty', 'label': 'الكمية المستلمة', 'old': '—', 'new': str(received_qty)})
        set_audit_meta(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=model.model_code,
            details=f"حدّث خطوة الأمبالاج ({step_label}) للموديل: {model.model_code}",
            changes=step_changes,
        )
        return Response({
            'model': ModelItemSerializer(model, context={'request': request}).data,
            'packagingRequirement': PackagingRequirementSerializer(requirement).data,
            'readiness': packaging_requirement_summary(model),
        })

    @action(detail=True, methods=['post'])
    def start_finishing(self, request, pk=None):
        """Starts the finishing stage for the requested model parts or routing unit."""
        model = self.get_object()
        try:
            assert_model_not_blocked_for_stage(model, 'finishing')
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        data = request.data or {}
        profile = getattr(request, 'user_profile', None)
        finishing_cost, finishing_total = read_department_cost_payload(
            request, profile, 'edit_assembly_prices', 'أسعار التشطيب'
        )
        parts = data.get('parts')
        if isinstance(parts, str):
            parts = [parts]
        if not isinstance(parts, list):
            parts = None

        raw_pieces_count = (
            data.get('pieces_count')
            if 'pieces_count' in data
            else data.get('piecesCount')
        )
        raw_routing_group_id = (
            data.get('routing_group_id')
            if 'routing_group_id' in data
            else data.get('routingGroupId')
        )
        raw_routing_piece_id = (
            data.get('routing_piece_id')
            if 'routing_piece_id' in data
            else data.get('routingPieceId')
        )
        raw_piece_label = (
            data.get('piece_label')
            if 'piece_label' in data
            else data.get('pieceLabel')
        )
        reminder_provided = (
            'daily_log_reminder_enabled' in data or 'dailyLogReminderEnabled' in data
        )
        raw_reminder = (
            data.get('daily_log_reminder_enabled')
            if 'daily_log_reminder_enabled' in data
            else data.get('dailyLogReminderEnabled')
        )
        if reminder_provided and raw_reminder is not None:
            if isinstance(raw_reminder, str):
                reminder_val = raw_reminder.strip().lower() in ('1', 'true', 'yes', 'on')
            else:
                reminder_val = bool(raw_reminder)
        else:
            reminder_val = None

        try:
            records = start_finishing_service(
                model,
                parts=parts,
                entry_date=data.get('entry_date') or data.get('entryDate'),
                expected_exit_date=data.get('expected_exit_date') or data.get('expectedExitDate'),
                notes=data.get('notes') or '',
                vendor_name=data.get('vendor_name') or data.get('vendorName') or '',
                user_name=data.get('user_name') or data.get('user') or 'مسؤول التشطيب',
                cost_per_piece=finishing_cost,
                total_cost=finishing_total,
                workshop=resolve_workshop_link(
                    data, data.get('vendor_name') or data.get('vendorName') or ''
                ),
                pieces_count=raw_pieces_count,
                routing_group_id=raw_routing_group_id,
                routing_piece_id=raw_routing_piece_id,
                piece_label=raw_piece_label,
                daily_log_reminder_enabled=reminder_val,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        set_audit_meta(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=model.model_code,
            details=f"بدء مرحلة التشطيب للموديل {model.model_code}",
        )
        log_price_change(
            request, 'الأسمبلي والأمبالاج', model.model_code,
            'سعر التشطيب للقطعة', finishing_cost,
        )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'finishingRecords': FinishingRecordSerializer(records, many=True, context={'request': request}).data,
            'partStages': part_stages_payload(refreshed_model),
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def receive_finishing(self, request, pk=None):
        """Receives one part from finishing; only that part moves to ironing."""
        model = self.get_object()
        data = request.data or {}
        record_id = data.get('record_id') or data.get('recordId')
        if not record_id:
            return Response({'detail': 'معرف سجل التشطيب مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        target_rec = resolve_by_id(FinishingRecord, record_id)
        if not target_rec or target_rec.model_id != model.id:
            return Response({'detail': 'سجل التشطيب غير موجود ضمن هذا الموديل'}, status=status.HTTP_404_NOT_FOUND)
        raw_defects = (
            data.get('defects_matrix')
            if 'defects_matrix' in data
            else data.get('defectsMatrix')
        )
        try:
            record = receive_finishing_service(
                record_id,
                actual_exit_date=data.get('actual_exit_date') or data.get('actualExitDate'),
                notes=data.get('notes') or '',
                user_name=data.get('user_name') or data.get('user') or 'مسؤول التشطيب',
                defects_matrix=raw_defects,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        set_audit_meta(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=model.model_code,
            details=f"استلام مرحلة التشطيب للموديل {model.model_code}",
        )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'finishingRecord': FinishingRecordSerializer(record, context={'request': request}).data,
            'finishingRecords': FinishingRecordSerializer(
                FinishingRecord.objects.filter(model=refreshed_model).order_by('part_type'), many=True,
                context={'request': request}
            ).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        })

    @action(detail=True, methods=['post'])
    def skip_finishing(self, request, pk=None):
        """Skips finishing for a single part / routing unit and advances it directly to ironing."""
        model = self.get_object()
        data = request.data or {}
        raw_rg = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        rg_id = None
        rp_id = None
        try:
            if raw_rg not in (None, ''):
                rg_id = int(raw_rg)
            if raw_rp not in (None, ''):
                rp_id = int(raw_rp)
        except (TypeError, ValueError):
            return Response({'detail': 'معرف مجموعة/قطعة خط السير غير صالح'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            assert_model_not_blocked_for_stage(
                model,
                'ironing',
                routing_piece_id=rp_id,
                routing_group_id=rg_id,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)

        actor = _safe_actor_user(request)
        user_name = (
            str(data.get('user_name') or data.get('user') or '').strip()
            or safe_actor_name(actor, fallback='مسؤول التشطيب')
        )
        reason = str(data.get('reason') or data.get('notes') or '').strip()

        try:
            result = skip_finishing_service(
                model,
                part_type=data.get('part_type') or data.get('partType'),
                piece_label=data.get('piece_label') or data.get('pieceLabel'),
                routing_group_id=rg_id,
                routing_piece_id=rp_id,
                reason=reason,
                user_name=user_name,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        bump_cache_version('state', 'notifications', 'tasks')
        piece_lbl = result.get('piece_label') or ''
        next_lbl = result.get('next_stage_label') or 'المكواة'
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=f'{model.model_code} - {piece_lbl}',
            details=(
                f"تخطي مرحلة التشطيب للقطعة [{piece_lbl}] بالموديل {model.model_code} إلى {next_lbl}"
                + (f" — السبب: {reason}" if reason else "")
            ),
            changes=[
                {'field': 'stage', 'label': f'مرحلة القطعة ({piece_lbl})', 'old': 'التشطيب', 'new': next_lbl},
            ],
            include_sudo=True,
        )
        request._audit_already_logged = True
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        })

    @action(detail=True, methods=['post'])
    def start_ironing(self, request, pk=None):
        """Starts (or updates) the ironing stage for one or more garment parts or routing unit."""
        model = self.get_object()
        data = request.data or {}
        raw_rg = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        try:
            assert_model_not_blocked_for_stage(
                model,
                'ironing',
                routing_piece_id=int(raw_rp) if raw_rp not in (None, '') else None,
                routing_group_id=int(raw_rg) if raw_rg not in (None, '') else None,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        except (TypeError, ValueError):
            return Response({'detail': 'معرف مجموعة/قطعة خط السير غير صالح'}, status=status.HTTP_400_BAD_REQUEST)

        profile = getattr(request, 'user_profile', None)
        ironing_cost, ironing_total = read_department_cost_payload(
            request, profile, 'edit_assembly_prices', 'أسعار المكواة'
        )
        parts = data.get('parts')
        if isinstance(parts, str):
            parts = [parts]
        if not isinstance(parts, list):
            parts = None

        raw_pieces_count = (
            data.get('pieces_count')
            if 'pieces_count' in data
            else data.get('piecesCount')
        )
        raw_piece_label = (
            data.get('piece_label')
            if 'piece_label' in data
            else data.get('pieceLabel')
        )
        reminder_provided = (
            'daily_log_reminder_enabled' in data or 'dailyLogReminderEnabled' in data
        )
        raw_reminder = (
            data.get('daily_log_reminder_enabled')
            if 'daily_log_reminder_enabled' in data
            else data.get('dailyLogReminderEnabled')
        )
        if reminder_provided and raw_reminder is not None:
            if isinstance(raw_reminder, str):
                reminder_val = raw_reminder.strip().lower() in ('1', 'true', 'yes', 'on')
            else:
                reminder_val = bool(raw_reminder)
        else:
            reminder_val = None

        try:
            records = start_ironing_service(
                model,
                part_type=data.get('part_type') or data.get('partType'),
                parts=parts,
                entry_date=data.get('entry_date') or data.get('entryDate'),
                expected_exit_date=data.get('expected_exit_date') or data.get('expectedExitDate'),
                notes=data.get('notes') or '',
                vendor_name=data.get('vendor_name') or data.get('vendorName') or '',
                user_name=data.get('user_name') or data.get('user') or 'مسؤول المكواة',
                cost_per_piece=ironing_cost,
                total_cost=ironing_total,
                workshop=resolve_workshop_link(
                    data, data.get('vendor_name') or data.get('vendorName') or ''
                ),
                pieces_count=raw_pieces_count,
                routing_group_id=raw_rg,
                routing_piece_id=raw_rp,
                piece_label=raw_piece_label,
                daily_log_reminder_enabled=reminder_val,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        set_audit_meta(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=model.model_code,
            details=f"بدء مرحلة المكواة للموديل {model.model_code}",
        )
        log_price_change(
            request, 'الأسمبلي والأمبالاج', model.model_code,
            'سعر المكواة للقطعة', ironing_cost,
        )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'assemblyStageRecords': AssemblyStageRecordSerializer(
                records, many=True, context={'request': request}
            ).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def skip_ironing(self, request, pk=None):
        """Skips ironing for a single part / routing unit and advances it directly to packaging."""
        model = self.get_object()
        data = request.data or {}
        raw_rg = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        rg_id = None
        rp_id = None
        try:
            if raw_rg not in (None, ''):
                rg_id = int(raw_rg)
            if raw_rp not in (None, ''):
                rp_id = int(raw_rp)
        except (TypeError, ValueError):
            return Response({'detail': 'معرف مجموعة/قطعة خط السير غير صالح'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            assert_model_not_blocked_for_stage(
                model,
                'packaging',
                routing_piece_id=rp_id,
                routing_group_id=rg_id,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)

        actor = _safe_actor_user(request)
        user_name = (
            str(data.get('user_name') or data.get('user') or '').strip()
            or safe_actor_name(actor, fallback='مسؤول المكواة')
        )
        reason = str(data.get('reason') or data.get('notes') or '').strip()

        try:
            result = skip_ironing_service(
                model,
                part_type=data.get('part_type') or data.get('partType'),
                piece_label=data.get('piece_label') or data.get('pieceLabel'),
                routing_group_id=rg_id,
                routing_piece_id=rp_id,
                reason=reason,
                user_name=user_name,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        bump_cache_version('state', 'notifications', 'tasks')
        piece_lbl = result.get('piece_label') or ''
        next_lbl = result.get('next_stage_label') or 'التعبئة والتغليف'
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=f'{model.model_code} - {piece_lbl}',
            details=(
                f"تخطي مرحلة المكواة للقطعة [{piece_lbl}] بالموديل {model.model_code} إلى {next_lbl}"
                + (f" — السبب: {reason}" if reason else "")
            ),
            changes=[
                {'field': 'stage', 'label': f'مرحلة القطعة ({piece_lbl})', 'old': 'المكواة', 'new': next_lbl},
            ],
            include_sudo=True,
        )
        request._audit_already_logged = True
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        })

    @action(detail=True, methods=['post'])
    def receive_ironing(self, request, pk=None):
        """Receives one part from ironing; that part then moves to packaging."""
        model = self.get_object()
        data = request.data or {}
        record_id = data.get('record_id') or data.get('recordId')
        if not record_id:
            return Response({'detail': 'معرف سجل المكواة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        target_rec = resolve_by_id(AssemblyStageRecord, record_id)
        if not target_rec or target_rec.model_id != model.id:
            return Response({'detail': 'سجل المكواة غير موجود ضمن هذا الموديل'}, status=status.HTTP_404_NOT_FOUND)
        try:
            record = receive_ironing_service(
                record_id,
                actual_exit_date=data.get('actual_exit_date') or data.get('actualExitDate'),
                notes=data.get('notes') or '',
                user_name=data.get('user_name') or data.get('user') or 'مسؤول المكواة',
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        set_audit_meta(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='status_change',
            target_name=model.model_code,
            details=f"استلام مرحلة المكواة للموديل {model.model_code}",
        )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'assemblyStageRecord': AssemblyStageRecordSerializer(
                record, context={'request': request}
            ).data,
            'assemblyStageRecords': AssemblyStageRecordSerializer(
                AssemblyStageRecord.objects.filter(model=refreshed_model).order_by('stage', 'part_type'),
                many=True, context={'request': request}
            ).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        })



    @action(detail=True, methods=['post'])
    def start_assembly_stage(self, request, pk=None):
        """Starts one assembly stage: ironing / packaging / dest."""
        model = self.get_object()
        data = request.data or {}
        profile = getattr(request, 'user_profile', None)
        assembly_cost, assembly_total = read_department_cost_payload(
            request, profile, 'edit_assembly_prices', 'أسعار الأسمبلي والأمبالاج'
        )
        stage = str(data.get('stage') or '').strip()
        if stage == 'packing':
            stage = 'packaging'
        if stage not in ASSEMBLY_STAGE_KEYS:
            return Response(
                {'detail': 'مرحلة الأسمبلي غير معروفة (المتاح: ironing / packaging / dest)'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        raw_rg = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        try:
            assert_model_not_blocked_for_stage(
                model,
                stage,
                routing_piece_id=int(raw_rp) if raw_rp not in (None, '') else None,
                routing_group_id=int(raw_rg) if raw_rg not in (None, '') else None,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        except (TypeError, ValueError):
            return Response({'detail': 'معرف مجموعة/قطعة خط السير غير صالح'}, status=status.HTTP_400_BAD_REQUEST)
        completed_pieces = data.get('completed_pieces')
        if completed_pieces is None:
            completed_pieces = data.get('completedPieces')
        expected_pieces = data.get('expected_pieces')
        if expected_pieces is None:
            expected_pieces = data.get('expectedPieces')
        raw_pieces_count = (
            data.get('pieces_count')
            if 'pieces_count' in data
            else data.get('piecesCount')
        )
        raw_piece_label = (
            data.get('piece_label')
            if 'piece_label' in data
            else data.get('pieceLabel')
        )
        reminder_provided = (
            'daily_log_reminder_enabled' in data or 'dailyLogReminderEnabled' in data
        )
        raw_reminder = (
            data.get('daily_log_reminder_enabled')
            if 'daily_log_reminder_enabled' in data
            else data.get('dailyLogReminderEnabled')
        )
        if reminder_provided and raw_reminder is not None:
            if isinstance(raw_reminder, str):
                reminder_val = raw_reminder.strip().lower() in ('1', 'true', 'yes', 'on')
            else:
                reminder_val = bool(raw_reminder)
        else:
            reminder_val = None
        try:
            record = start_assembly_stage_service(
                model,
                stage,
                entry_date=data.get('entry_date') or data.get('entryDate'),
                expected_exit_date=data.get('expected_exit_date') or data.get('expectedExitDate'),
                notes=data.get('notes') or '',
                vendor_name=data.get('vendor_name') or data.get('vendorName') or '',
                part_type=data.get('part_type') or data.get('partType'),
                user_name=data.get('user_name') or data.get('user') or 'مسؤول الأسمبلي',
                cost_per_piece=assembly_cost,
                total_cost=assembly_total,
                workshop=resolve_workshop_link(
                    data, data.get('vendor_name') or data.get('vendorName') or ''
                ),
                completed_pieces=completed_pieces,
                expected_pieces=expected_pieces,
                pieces_count=raw_pieces_count,
                routing_group_id=raw_rg,
                routing_piece_id=raw_rp,
                piece_label=raw_piece_label,
                daily_log_reminder_enabled=reminder_val,
            )
        except PackagingStockShortageError as exc:
            return Response(
                {
                    'detail': str(exc),
                    'error': str(exc),
                    'code': 'packaging_material_shortage',
                    'shortages': exc.shortages,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        log_price_change(
            request, 'الأسمبلي والأمبالاج', model.model_code,
            f'سعر مرحلة {stage}', assembly_cost,
        )
        deducted_now = getattr(record, '_deducted_now', None) or []
        if stage == 'packaging' and deducted_now:
            deduct_changes = [
                {
                    'field': f"pack_mat_{item['size_rule_id']}",
                    'label': f"{item['material_name']} ({item['size_group_name']})",
                    'old': f"{item['old_stock']:g} {item['unit']}",
                    'new': f"{item['new_stock']:g} {item['unit']} (خصم {item['amount']:g})",
                }
                for item in deducted_now
            ]
            set_audit_meta(
                request,
                section='الأسمبلي والأمبالاج',
                action_type='transaction',
                target_name=model.model_code,
                details=(
                    f"دخول الموديل {model.model_code} لمرحلة التعبئة والتغليف مع خصم تلقائي لـ "
                    f"{len(deducted_now)} خامة تغليف"
                ),
                changes=deduct_changes,
            )
        elif stage == 'dest' and record.completed_pieces is not None:
            set_audit_meta(
                request,
                section='الأسمبلي والأمبالاج',
                action_type='status_change',
                target_name=model.model_code,
                details=(
                    f"تحديث مرحلة الدَست للموديل {model.model_code} — "
                    f"المتوقع: {record.expected_pieces}، المنفذ: {record.completed_pieces}، العجز: {record.shortage_pieces}"
                ),
                changes=[
                    {'field': 'expected_pieces', 'label': 'العدد المتوقع', 'old': '—', 'new': str(record.expected_pieces)},
                    {'field': 'completed_pieces', 'label': 'العدد المنفذ فعلياً', 'old': '—', 'new': str(record.completed_pieces)},
                    {'field': 'shortage_pieces', 'label': 'العجز', 'old': '—', 'new': str(record.shortage_pieces)},
                ],
            )
            if int(record.shortage_pieces or 0) > 0:
                try:
                    from .views_chat import emit_chat_bot_alert
                    emit_chat_bot_alert(
                        'shortages',
                        f"⚠️ تنبيه عجز في الدَست للموديل {model.model_code}: المتوقع {record.expected_pieces} قطعة، المنفذ {record.completed_pieces} قطعة — العجز: {record.shortage_pieces} قطعة.",
                        model_item=model,
                    )
                except Exception:
                    pass
        else:
            set_audit_meta(
                request,
                section='الأسمبلي والأمبالاج',
                action_type='status_change',
                target_name=model.model_code,
                details=f"بدء مرحلة ({stage}) في الأسمبلي والأمبالاج للموديل {model.model_code}",
            )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'assemblyStageRecord': AssemblyStageRecordSerializer(
                record, context={'request': request}
            ).data,
            'partStages': part_stages_payload(refreshed_model),
            'readiness': packaging_requirement_summary(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
            'deductedMaterials': deducted_now,
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def receive_assembly_stage(self, request, pk=None):
        """Completes one assembly stage record and moves the model to the next stage."""
        model = self.get_object()
        data = request.data or {}
        record_id = data.get('record_id') or data.get('recordId')
        if not record_id:
            return Response({'detail': 'معرف سجل المرحلة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        target_rec = resolve_by_id(AssemblyStageRecord, record_id)
        if not target_rec or target_rec.model_id != model.id:
            return Response({'detail': 'سجل المرحلة غير موجود ضمن هذا الموديل'}, status=status.HTTP_404_NOT_FOUND)
        completed_pieces = data.get('completed_pieces')
        if completed_pieces is None:
            completed_pieces = data.get('completedPieces')
        raw_variance = (
            data.get('packaging_variance_matrix')
            if 'packaging_variance_matrix' in data
            else data.get('packagingVarianceMatrix')
        )
        if raw_variance is not None and not isinstance(raw_variance, dict):
            return Response(
                {'detail': 'بيانات مصفوفة فروق وبواقي التعبئة والتغليف غير صالحة'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            record = receive_assembly_stage_service(
                record_id,
                actual_exit_date=data.get('actual_exit_date') or data.get('actualExitDate'),
                notes=data.get('notes') or '',
                user_name=data.get('user_name') or data.get('user') or 'مسؤول الأسمبلي',
                completed_pieces=completed_pieces,
                packaging_variance_matrix=raw_variance,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        if record.stage == 'dest':
            set_audit_meta(
                request,
                section='الأسمبلي والأمبالاج',
                action_type='status_change',
                target_name=model.model_code,
                details=(
                    f"استلام الموديل {model.model_code} من الدَست — "
                    f"المتوقع: {record.expected_pieces}، المنفذ فعلياً: {record.completed_pieces}، العجز: {record.shortage_pieces}"
                ),
                changes=[
                    {'field': 'expected_pieces', 'label': 'العدد المتوقع', 'old': '—', 'new': str(record.expected_pieces)},
                    {'field': 'completed_pieces', 'label': 'العدد المنفذ فعلياً', 'old': '—', 'new': str(record.completed_pieces)},
                    {'field': 'shortage_pieces', 'label': 'العجز', 'old': '—', 'new': str(record.shortage_pieces)},
                ],
            )
            if int(record.shortage_pieces or 0) > 0:
                try:
                    from .views_chat import emit_chat_bot_alert
                    emit_chat_bot_alert(
                        'shortages',
                        f"⚠️ تنبيه عجز في الدَست للموديل {model.model_code}: المتوقع {record.expected_pieces} قطعة، المنفذ {record.completed_pieces} قطعة — العجز: {record.shortage_pieces} قطعة.",
                        model_item=model,
                    )
                except Exception:
                    pass
        else:
            set_audit_meta(
                request,
                section='الأسمبلي والأمبالاج',
                action_type='status_change',
                target_name=model.model_code,
                details=f"استلام مرحلة ({record.stage}) في الأسمبلي والأمبالاج للموديل {model.model_code}",
            )
        refreshed_model = self.get_queryset().get(pk=model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'assemblyStageRecord': AssemblyStageRecordSerializer(
                record, context={'request': request}
            ).data,
            'assemblyStageRecords': AssemblyStageRecordSerializer(
                AssemblyStageRecord.objects.filter(model=refreshed_model).order_by('stage', 'part_type'),
                many=True, context={'request': request}
            ).data,
            'partStages': part_stages_payload(refreshed_model),
            'packagingReadiness': packaging_readiness(refreshed_model),
        })

    @action(detail=True, methods=['get'])
    def part_stages(self, request, pk=None):
        """Returns the independent stage of every garment part of the model."""
        model = self.get_object()
        return Response({
            'model_id': get_ext_id(model),
            'model_code': model.model_code,
            'model_status': model.status,
            'partStages': part_stages_payload(model),
            'packagingReadiness': packaging_readiness(model),
        })

    @action(detail=True, methods=['get'], url_path='packaging-expected')
    def packaging_expected(self, request, pk=None):
        """Returns the expected sets and expected leftovers breakdown per (color × size) for packaging."""
        model = self.get_object()
        expected_breakdown = compute_packaging_expected_breakdown(model)
        pack_rec = AssemblyStageRecord.objects.filter(model=model, stage='packaging').first()
        return Response({
            'model_id': get_ext_id(model),
            'model_code': model.model_code,
            'assembly_record_id': get_ext_id(pack_rec) if pack_rec else None,
            'expected_breakdown': expected_breakdown,
            'packaging_variance_matrix': (
                pack_rec.packaging_variance_matrix
                if pack_rec and isinstance(pack_rec.packaging_variance_matrix, dict)
                else {}
            ),
            'total_packed_sets': int(pack_rec.total_packed_sets or 0) if pack_rec else 0,
            'total_actual_leftover': int(pack_rec.total_actual_leftover or 0) if pack_rec else 0,
            'total_variance_diff': int(pack_rec.total_variance_diff or 0) if pack_rec else 0,
        })

    @action(detail=True, methods=['get'], url_path='rollback-preview')
    def rollback_preview(self, request, pk=None):
        """معاينة المرحلة الحالية والمراحل السابقة المتاحة للتراجع قبل التنفيذ."""
        model = self.get_object()
        return Response(build_rollback_preview(model))

    @action(detail=True, methods=['post'], url_path='rollback-stage')
    def rollback_stage(self, request, pk=None):
        """تنفيذ التراجع الذري الآمن للموديل بالكامل أو لقطعة/جزء محدد مع حفظ Snapshot دائم."""
        model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        target_stage = request.data.get('target_stage') or request.data.get('targetStage') or ''
        reason = request.data.get('reason') or ''
        scope = request.data.get('scope') or 'model'
        routing_piece_id = (
            request.data.get('routing_piece_id')
            if request.data.get('routing_piece_id') is not None
            else request.data.get('routingPieceId')
        )
        part_type = request.data.get('part_type') or request.data.get('partType')
        target_step_index = (
            request.data.get('target_step_index')
            if request.data.get('target_step_index') is not None
            else request.data.get('targetStepIndex')
        )
        try:
            rollback_log, updated_model = execute_model_stage_rollback(
                model,
                target_stage,
                reason,
                request,
                profile,
                scope=scope,
                routing_piece_id=routing_piece_id,
                part_type=part_type,
                target_step_index=target_step_index,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        sync_reserved_quantities()
        refreshed_model = self.get_queryset().get(pk=updated_model.pk)
        return Response({
            'status': 'rolled_back',
            'rollback_log': ModelStageRollbackLogSerializer(rollback_log, context={'request': request}).data,
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'preview': build_rollback_preview(refreshed_model),
        })

    @action(detail=True, methods=['get', 'post'], url_path='chatter')
    def chatter(self, request, pk=None):
        """
        ملاحظات وتايم لاين الموديل (Odoo Chatter):
        - GET  /api/models/<id>/chatter/?filter=all|notes|system
          يُرجع خطاً زمنياً موحّداً ومرتباً يجمع أحداث ModelTimeline التلقائية + ملاحظات الفريق ModelChatterNote.
        - POST /api/models/<id>/chatter/
          إضافة ملاحظة جديدة مع دعم @منشن وإرفاق صورة اختيارية (R2) وتسجيلها في AuditLog مع توافق Sudo.
        """
        model = self.get_object()
        if request.method == 'GET':
            filter_mode = str(request.query_params.get('filter') or 'all').strip().lower()
            if filter_mode not in ('all', 'notes', 'system'):
                filter_mode = 'all'

            timeline_qs = ModelTimeline.objects.filter(model=model).order_by('-timestamp', '-id')
            notes_qs = ModelChatterNote.objects.filter(model_item=model).select_related('author').order_by('-created_at', '-id')

            from .serializers import sanitize_timeline_details
            system_entries = []
            for tl in timeline_qs:
                iso_ts = tl.timestamp.isoformat() if tl.timestamp else ''
                system_entries.append({
                    'id': f"tl-{get_ext_id(tl)}",
                    'raw_id': get_ext_id(tl),
                    'entry_type': 'system',
                    'stage': tl.stage or '',
                    'title': tl.title or tl.stage or 'حدث نظام',
                    'body': tl.notes or '',
                    'author_name': tl.user or 'النظام',
                    'author_key': '',
                    'mentioned_user_keys': [],
                    'attachment_url': '',
                    'details': sanitize_timeline_details(tl.details, {'request': request}),
                    'timestamp_str': tl.timestamp_str or (tl.timestamp.strftime('%Y-%m-%d %H:%M') if tl.timestamp else ''),
                    'created_at': iso_ts,
                })

            note_entries = []
            for note in notes_qs:
                iso_ts = note.created_at.isoformat() if note.created_at else ''
                author_key = ''
                if note.author_id and note.author is not None:
                    author_key = note.author.client_id or str(note.author_id)
                note_entries.append({
                    'id': f"note-{get_ext_id(note)}",
                    'raw_id': get_ext_id(note),
                    'entry_type': 'note',
                    'stage': '',
                    'title': 'ملاحظة فريق',
                    'body': note.body or '',
                    'author_name': note.author_name or (note.author.real_name if note.author_id and note.author else 'مستخدم'),
                    'author_key': author_key,
                    'mentioned_user_keys': list(note.mentioned_user_keys or []),
                    'attachment_url': note.attachment_url or '',
                    'details': {},
                    'timestamp_str': note.created_at.strftime('%Y-%m-%d %H:%M') if note.created_at else '',
                    'created_at': iso_ts,
                })

            if filter_mode == 'notes':
                combined = note_entries
            elif filter_mode == 'system':
                combined = system_entries
            else:
                combined = sorted(
                    system_entries + note_entries,
                    key=lambda item: (item.get('created_at') or '', item.get('id') or ''),
                    reverse=True,
                )

            return Response({
                'model_id': get_ext_id(model),
                'model_code': model.model_code,
                'filter': filter_mode,
                'notes_count': len(note_entries),
                'system_count': len(system_entries),
                'total_count': len(note_entries) + len(system_entries),
                'items': combined,
            })

        # POST: إضافة ملاحظة جديدة
        data = request.data if isinstance(request.data, dict) else {}
        body = str(data.get('body') or data.get('notes') or '').strip()
        raw_attachment = str(data.get('attachment_url') or data.get('attachmentUrl') or '').strip()
        if not body and not raw_attachment:
            return Response(
                {'detail': 'يجب كتابة نص الملاحظة أو إرفاق صورة على الأقل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        attachment_url = ''
        if raw_attachment:
            try:
                attachment_url = clean_image_value(raw_attachment, 'chatter', 'صورة مرفق الملاحظة') or ''
            except Exception as exc:
                return Response(
                    {'detail': format_validation_error(exc, 'تعذر معالجة الصورة المرفقة')},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        raw_mentions = data.get('mentioned_user_keys') or data.get('mentionedUserKeys') or []
        mentioned_keys = []
        if isinstance(raw_mentions, list):
            seen_m = set()
            for k in raw_mentions:
                ck = str(k or '').strip()
                if ck and ck not in seen_m:
                    seen_m.add(ck)
                    mentioned_keys.append(ck)

        profile = getattr(request, 'user_profile', None)
        actor_fk = safe_actor_profile(request)
        author_name = safe_actor_name(profile, fallback='مستخدم')

        note = ModelChatterNote.objects.create(
            model_item=model,
            author=actor_fk,
            author_name=author_name,
            body=body,
            mentioned_user_keys=mentioned_keys,
            attachment_url=attachment_url,
        )

        preview_txt = (body[:90] + '…') if len(body) > 90 else (body or 'صورة مرفقة')
        set_audit_meta(
            request,
            section='الموديلات',
            action_type='create',
            target_name=model.model_code,
            details=f"إضافة ملاحظة Chatter على الموديل {model.model_code}: {preview_txt}",
            changes=[
                {'field': 'chatter_note', 'label': 'ملاحظة الموديل', 'old': '—', 'new': preview_txt},
            ],
        )

        author_key = (actor_fk.client_id or str(actor_fk.pk)) if actor_fk is not None else ''
        return Response({
            'id': f"note-{get_ext_id(note)}",
            'raw_id': get_ext_id(note),
            'entry_type': 'note',
            'stage': '',
            'title': 'ملاحظة فريق',
            'body': note.body or '',
            'author_name': note.author_name,
            'author_key': author_key,
            'mentioned_user_keys': list(note.mentioned_user_keys or []),
            'attachment_url': note.attachment_url or '',
            'details': {},
            'timestamp_str': note.created_at.strftime('%Y-%m-%d %H:%M') if note.created_at else '',
            'created_at': note.created_at.isoformat() if note.created_at else '',
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='duplicate')
    def duplicate(self, request, pk=None):
        """
        نسخ كموديل جديد (Duplicate Model) في قسم التصميم:
        ينشئ موديلاً جديداً في مرحلة التصميم منسوخاً منه (النوع، المصنع، فئة المقاسات، التركيب/القطع،
        خطة الأقمشة، وخطة الإكسسوارات) مع تصفير جميع الكميات المصروفة (issued_quantity = 0)
        وبدون نسخ أي سجلات قص أو فرز أو مطابع أو مكن أو مخزون تام أو خصم أي رصيد مخزن.
        """
        source = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        new_code = str(data.get('new_model_code') or data.get('newModelCode') or '').strip().upper()
        if not new_code:
            return Response({'detail': 'كود الموديل الجديد مطلوب.'}, status=status.HTTP_400_BAD_REQUEST)

        existing = ModelItem.objects.filter(model_code__iexact=new_code).first()
        if existing and not existing.is_deleted:
            return Response(
                {'detail': f'كود الموديل ({new_code}) مستخدم بالفعل! اختر كوداً آخر.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        copy_fabrics = parse_bool_flag(data.get('copy_fabrics', data.get('copyFabrics', True)), default=True)
        copy_accessories = parse_bool_flag(data.get('copy_accessories', data.get('copyAccessories', True)), default=True)
        copy_sizes = parse_bool_flag(data.get('copy_sizes', data.get('copySizes', True)), default=True)

        profile = getattr(request, 'user_profile', None)
        user_name = safe_actor_name(profile, fallback='مسؤول التصميم')
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

        with transaction.atomic():
            if existing and existing.is_deleted:
                _archive_soft_deleted_model_code(existing)

            comp = source.garment_composition or DEFAULT_GARMENT_COMPOSITION
            if comp not in COMPOSITION_TO_PARTS:
                comp = DEFAULT_GARMENT_COMPOSITION
            parts = list(source.garment_parts or COMPOSITION_TO_PARTS[comp])

            new_model = ModelItem(
                model_code=new_code,
                model_type=source.model_type or 'أولادي',
                factory=source.factory,
                status='مرحلة التصميم',
                size_category_id=(source.size_category_id or '') if copy_sizes else '',
                main_marker_url='',
                print_marker_url='',
                target_cut_quantity=int(source.target_cut_quantity or 0),
                total_cut_pieces=0,
                garment_composition=comp,
                garment_parts=parts,
                part_stages={},
                design_notes=source.design_notes or '',
                notes_shirt=source.notes_shirt or '',
                notes_pants=source.notes_pants or '',
                notes_jacket=source.notes_jacket or '',
                image=source.image or '',
            )
            new_model._skip_timeline_signal = True
            new_model.save()

            copied_fabrics_count = 0
            if copy_fabrics:
                src_reqs = list(ModelRequirement.objects.filter(model=source).select_related('color').order_by('id'))
                for req in src_reqs:
                    ModelRequirement.objects.create(
                        model=new_model,
                        color=req.color,
                        part_name=req.part_name,
                        planned_quantity=float(req.planned_quantity or 0.0),
                        unit_price_snapshot=req.unit_price_snapshot or Decimal('0.00'),
                    )
                    copied_fabrics_count += 1

            copied_accessories_count = 0
            if copy_accessories:
                src_accs = list(ModelAccessory.objects.filter(model=source).order_by('id'))
                for acc in src_accs:
                    ModelAccessory.objects.create(
                        model=new_model,
                        accessory_id_ref=acc.accessory_id_ref,
                        accessory_code=acc.accessory_code,
                        accessory_name=acc.accessory_name,
                        target_type=acc.target_type,
                        piece_consumption=acc.piece_consumption,
                        planned_quantity=acc.planned_quantity,
                        unit=acc.unit,
                        image=acc.image,
                        unit_price_snapshot=acc.unit_price_snapshot or Decimal('0.00'),
                        is_issued=False,
                        issued_quantity=Decimal('0'),
                        issued_to='',
                        issued_at='',
                        issued_by='',
                    )
                    copied_accessories_count += 1

            ModelTimeline.objects.create(
                model=new_model,
                stage='مرحلة التصميم',
                title=f'إنشاء الموديل بالنسخ من {source.model_code}',
                notes=(
                    f"تم نسخ الموديل {new_code} من الموديل {source.model_code} "
                    f"(أقمشة مخططة: {copied_fabrics_count}، إكسسوارات مخططة: {copied_accessories_count}، "
                    f"بكميات مصروفة = 0 وبدون أي خصم من المخازن)."
                ),
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'design_duplicate',
                    'source_model_id': get_ext_id(source),
                    'source_model_code': source.model_code,
                    'copied_fabrics_count': copied_fabrics_count,
                    'copied_accessories_count': copied_accessories_count,
                    'copy_sizes': copy_sizes,
                    'operator_name': user_name,
                },
            )

        sync_reserved_quantities()
        self._audit_created_instance = new_model
        set_audit_meta(
            request,
            section='التصميم',
            action_type='create',
            target_name=new_model.model_code,
            details=(
                f"نسخ الموديل {source.model_code} إلى موديل جديد {new_model.model_code} في مرحلة التصميم "
                f"(أقمشة: {copied_fabrics_count}، إكسسوارات: {copied_accessories_count}، مصروف = 0)"
            ),
            changes=[
                {'field': 'source_model_code', 'label': 'الموديل الأصلي', 'old': source.model_code, 'new': new_model.model_code},
                {'field': 'copied_fabrics', 'label': 'خطة الأقمشة المنسوخة', 'old': '—', 'new': str(copied_fabrics_count)},
                {'field': 'copied_accessories', 'label': 'خطة الإكسسوارات المنسوخة', 'old': '—', 'new': str(copied_accessories_count)},
            ],
        )

        payload = ModelItemSerializer(new_model, context={'request': request}).data
        payload['copied_fabrics_count'] = copied_fabrics_count
        payload['copied_accessories_count'] = copied_accessories_count
        payload['source_model_code'] = source.model_code
        return Response(payload, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['get', 'put'], url_path='routing')
    def routing(self, request, pk=None):
        """
        GET  /api/models/<id>/routing/  — استرجاع خط السير الديناميكي الكامل للموديل (المجموعات + القطع + الرسمة + الخطوات المترجمة).
        PUT  /api/models/<id>/routing/  — التحقق من الرسمة البصرية وترجمتها وحفظها ذرياً وضبط routing_mode='custom'
                                          مع تسجيل العملية في AuditLog بقسم 'التصميم' سيرفرياً.
        """
        model = self.get_object()
        if request.method == 'GET':
            return Response(serialize_model_routing(model))

        profile = getattr(request, 'user_profile', None)
        if not is_sudo_account(profile):
            if profile is None or not profile.has_perm('design_edit'):
                raise PermissionDenied('ليس لديك صلاحية تعديل خط سير الموديل في قسم التصميم')

        old_mode = model.routing_mode or 'legacy'
        old_pieces_count = model.routing_pieces.count()
        old_groups_count = model.routing_groups.count()

        try:
            summary = save_model_routing(model, request.data)
        except RoutingValidationError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        # رصد تعديل خط السير لموديل عليه خامات مصروفة أو تجاوز التصميم
        has_materials_issued = (
            model.status not in DESIGN_STAGES
            or model.cutting_records.exists()
            or model.accessories.filter(is_issued=True).exists()
        )
        if has_materials_issued:
            record_material_anomaly(
                anomaly_type='routing_change_with_materials',
                severity='high',
                model_item=model,
                material_type='routing',
                material_id_snapshot=str(model.pk),
                material_name_snapshot=f'خط سير الموديل {model.model_code}',
                before_payload={
                    'target_kind': 'routing',
                    'routing_mode': old_mode,
                    'groups_count': old_groups_count,
                    'pieces_count': old_pieces_count,
                    'status': model.status,
                },
                after_payload={
                    'target_kind': 'routing',
                    'routing_mode': 'custom',
                    'groups_count': summary['groups_count'],
                    'pieces_count': summary['pieces_count'],
                    'total_steps': summary['total_steps'],
                    'status': model.status,
                },
                stock_delta=Decimal('0'),
                actor_profile=profile,
            )

        # تحديد قسم سجل التدقيق حصراً من السيرفر ('التصميم') بدون الاعتماد على X-Audit-Section.
        set_audit_meta(
            request,
            section='التصميم',
            action_type='update',
            target_name=model.model_code,
            details=(
                f"حفظ خط سير الموديل الديناميكي ({model.model_code}): "
                f"{summary['pieces_count']} قطعة، {summary['groups_count']} مجموعة، {summary['total_steps']} خطوة مترجمة"
            ),
            changes=[
                {'field': 'routing_mode', 'label': 'وضع خط السير', 'old': old_mode, 'new': 'custom'},
                {'field': 'routing_groups', 'label': 'عدد المجموعات', 'old': str(old_groups_count), 'new': str(summary['groups_count'])},
                {'field': 'routing_pieces', 'label': 'عدد القطع', 'old': str(old_pieces_count), 'new': str(summary['pieces_count'])},
                {'field': 'routing_steps', 'label': 'إجمالي الخطوات المترجمة', 'old': '—', 'new': str(summary['total_steps'])},
            ],
        )

        refreshed = ModelItem.objects.get(pk=model.pk)
        return Response(serialize_model_routing(refreshed))

    @action(detail=True, methods=['post'], url_path='routing-conversion-preview')
    def routing_conversion_preview(self, request, pk=None):
        """
        POST /api/models/<id>/routing-conversion-preview/
        يفحص هل الموديل Legacy وله خامات/مراحل مسجلة، ويحسب أعلى مرحلة وصل إليها
        والخطوات المسموحة لكل قطعة في خط السير المقترح.
        """
        model = self.get_object()
        payload = request.data if isinstance(request.data, dict) else {}
        proposed_routing = payload.get('routing_payload') or payload.get('routingPayload') or payload
        try:
            preview = build_routing_conversion_preview(model, proposed_routing)
        except RoutingValidationError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(preview)

    @action(detail=True, methods=['post'], url_path='convert-to-dynamic-routing')
    def convert_to_dynamic_routing(self, request, pk=None):
        """
        POST /api/models/<id>/convert-to-dynamic-routing/
        ينفذ تحويل موديل Legacy (له خامات أو مراحل مسجلة) إلى خط السير الديناميكي بأحد وضعين:
        - reset_and_refund: استرداد الخامات للمخازن + مسح السجلات القديمة + بدء كل القطع من التصميم.
        - preserve_and_place: الإبقاء على الخامات + وضع كل قطعة عند خطوة لا تتجاوز highest_reached_stage.
        """
        model = self.get_object()
        profile = getattr(request, 'user_profile', None)
        if not is_sudo_account(profile):
            if profile is None or not profile.has_perm('design_edit'):
                raise PermissionDenied('ليس لديك صلاحية تحويل خط سير الموديل في قسم التصميم')

        data = request.data if isinstance(request.data, dict) else {}
        mode = data.get('mode')
        routing_payload = data.get('routing_payload') or data.get('routingPayload')
        if routing_payload is None:
            routing_payload = {
                'groups': data.get('groups', []),
                'pieces': data.get('pieces', []),
            }
        piece_placements = data.get('piece_placements') or data.get('piecePlacements')

        try:
            result = convert_legacy_model_to_dynamic_routing(
                model,
                mode=mode,
                routing_payload=routing_payload,
                piece_placements=piece_placements,
                request=request,
                profile=profile,
            )
        except RoutingValidationError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(result)


class ModelRequirementViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'design'
    queryset = ModelRequirement.objects.select_related('model', 'color', 'color__fabric').all()
    serializer_class = ModelRequirementSerializer

    def list(self, request, *args, **kwargs):
        queryset = list(self.filter_queryset(self.get_queryset()))
        model_ids = sorted({r.model_id for r in queryset if r.model_id})
        ledger_map = compute_fabric_ledger_for_models(model_ids)
        serializer = self.get_serializer(
            queryset,
            many=True,
            context={'request': request, 'fabric_ledger_map': ledger_map},
        )
        return Response(serializer.data)

    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()
        ledger_map = compute_fabric_ledger_for_models([instance.model_id])
        serializer = self.get_serializer(
            instance,
            context={'request': request, 'fabric_ledger_map': ledger_map},
        )
        return Response(serializer.data)

    def _actor_name(self, request):
        profile = getattr(request, 'user_profile', None)
        data = getattr(request, 'data', {}) or {}
        return (
            (data.get('user_name') or '').strip()
            or (getattr(profile, 'real_name', '') if profile else '')
            or (getattr(profile, 'username', '') if profile else '')
            or 'مسؤول التصميم'
        )

    def create(self, request, *args, **kwargs):
        data = request.data
        target_model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        target_color = resolve_by_id(FabricColor, data.get('color_id') or data.get('colorId'))
        if not target_model or not target_color:
            return Response({'detail': 'الموديل أو اللون غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            qty_dec = to_dec(
                parse_finite_float(
                    data.get('planned_quantity') if 'planned_quantity' in data else data.get('plannedQuantity'),
                    'الكمية المطلوبة للقماش',
                    default=0.0,
                    minimum=0.0,
                ),
                Decimal('0'),
                places=3,
            )
            qty = float(qty_dec)
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        part_name = (data.get('part_name') or data.get('partName') or '').strip()
        user_name = self._actor_name(request)
        adj = None
        is_post_cutting = False
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
                color = FabricColor.objects.select_for_update(of=('self',)).select_related('fabric').get(pk=target_color.pk)
                is_post_cutting = (model.status not in DESIGN_STAGES) or model.cutting_records.exists()
                if is_post_cutting and qty_dec > Decimal('0'):
                    adj = _apply_post_cutting_requirement_stock_delta(
                        model=model,
                        color_obj=color,
                        delta_qty=qty_dec,
                        part_name=part_name,
                        old_qty=Decimal('0'),
                        new_qty=qty_dec,
                        user_name=user_name,
                    )
                req = ModelRequirement.objects.create(
                    client_id=data.get('id') or data.get('client_id'),
                    model=model,
                    color=color,
                    part_name=part_name,
                    planned_quantity=qty,
                    # التقاط سعر الوحدة الحالي للون وقت ربط المتطلب بالموديل.
                    unit_price_snapshot=color.price_per_unit or 0,
                )
                sync_reserved_quantities()
                ledger_map = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if is_post_cutting and qty_dec > Decimal('0'):
            old_stk = adj['old_stock'] if adj else float(to_dec(color.quantity, Decimal('0'), places=3))
            new_stk = adj['new_stock'] if adj else old_stk
            wh_delta = adj['warehouse_stock_delta'] if adj else Decimal('0.000')
            unit_lbl = adj['unit'] if adj else (getattr(color.fabric, 'unit', 'كجم') or 'كجم')
            color_lbl = adj['color_label'] if adj else f"{color.fabric.name} - {color.color_code}"
            record_material_anomaly(
                anomaly_type='post_cutting_fabric_edit',
                severity='critical' if qty_dec >= Decimal('10') else 'high',
                model_item=model,
                material_type='fabric',
                material_id_snapshot=str(color.pk),
                material_name_snapshot=color_lbl,
                before_payload={
                    'target_kind': 'model_requirement',
                    'action': 'create',
                    'requirement_id': req.pk,
                    'color_id': color.pk,
                    'fabric_color_id': color.pk,
                    'fabric_color_label': color_lbl,
                    'color_code': color.color_code,
                    'color_name': color.color_name,
                    'fabric_name': color.fabric.name,
                    'part_name': part_name,
                    'weight_kg': 0.0,
                    'before_kg': 0.0,
                    'unit': unit_lbl,
                    'warehouse_stock': old_stk,
                },
                after_payload={
                    'target_kind': 'model_requirement',
                    'action': 'create',
                    'requirement_id': req.pk,
                    'color_id': color.pk,
                    'fabric_color_id': color.pk,
                    'fabric_color_label': color_lbl,
                    'color_code': color.color_code,
                    'color_name': color.color_name,
                    'fabric_name': color.fabric.name,
                    'part_name': part_name,
                    'weight_kg': qty,
                    'before_kg': 0.0,
                    'after_kg': qty,
                    'stock_delta_applied': True,
                    'stock_delta_kg': float(wh_delta),
                    'requested_delta_kg': qty,
                    'unit': unit_lbl,
                    'warehouse_stock': new_stk,
                },
                stock_delta=wh_delta,
                actor_name=user_name,
                actor_profile=getattr(request, 'user_profile', None),
            )

        if adj:
            set_audit_meta(
                request,
                section='مخزن القماش',
                action_type='transaction',
                target_name=model.model_code,
                details=f"إضافة متطلب قماش بعد القص لموديل {model.model_code} ({part_name or adj['color_label']}): {fmt_dec(qty_dec)} {adj['unit']}",
                changes=[
                    {'field': 'planned_quantity', 'label': f'كمية القماش ({part_name or "متطلب"})', 'old': '0', 'new': fmt_dec(qty_dec)},
                    {'field': 'stock', 'label': f"رصيد المخزن ({adj['color_label']})", 'old': f"{fmt_dec(adj['old_stock'])} {adj['unit']}", 'new': f"{fmt_dec(adj['new_stock'])} {adj['unit']}"},
                ],
                include_sudo=True,
            )
        return Response(
            ModelRequirementSerializer(req, context={'request': request, 'fabric_ledger_map': ledger_map}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        target_req = self.get_object()
        data = request.data
        user_name = self._actor_name(request)
        audit_changes = []
        stock_adjusted = False
        post_issue_edited = False
        anomaly_info = None
        try:
            with transaction.atomic():
                req = (
                    ModelRequirement.objects.select_for_update(of=('self',))
                    .select_related('model', 'color', 'color__fabric')
                    .get(pk=target_req.pk)
                )
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=req.model_id)
                old_color_pk = req.color_id
                old_color_obj = req.color
                old_qty = to_dec(req.planned_quantity, Decimal('0'), places=3)
                old_part = req.part_name or ''

                new_color_obj = req.color
                if 'color_id' in data or 'colorId' in data:
                    resolved = resolve_by_id(FabricColor, data.get('color_id') or data.get('colorId'))
                    if resolved:
                        new_color_obj = resolved
                new_part = (
                    (data.get('part_name') or data.get('partName') or old_part).strip()
                    if ('part_name' in data or 'partName' in data)
                    else old_part
                )
                if 'planned_quantity' in data or 'plannedQuantity' in data:
                    raw_q = data.get('planned_quantity') if 'planned_quantity' in data else data.get('plannedQuantity')
                    new_qty = to_dec(
                        parse_finite_float(raw_q, 'الكمية المطلوبة للقماش', default=0.0, minimum=0.0),
                        Decimal('0'),
                        places=3,
                    )
                else:
                    new_qty = old_qty

                is_post_cutting = (model.status not in DESIGN_STAGES) or model.cutting_records.exists()
                adj_old = None
                adj_new = None
                adj_same = None
                if is_post_cutting:
                    color_pks = sorted({pk for pk in (old_color_pk, getattr(new_color_obj, 'pk', None)) if pk})
                    locked_colors = {
                        c.pk: c
                        for c in FabricColor.objects.select_for_update(of=('self',))
                        .select_related('fabric')
                        .filter(pk__in=color_pks)
                        .order_by('pk')
                    }
                    other_reqs_old_color = list(
                        ModelRequirement.objects.select_for_update(of=('self',))
                        .filter(model=model, color_id=old_color_pk)
                        .exclude(pk=req.pk)
                    )
                    other_planned_old_color = sum(
                        (to_dec(r.planned_quantity, Decimal('0'), places=3) for r in other_reqs_old_color),
                        Decimal('0.000'),
                    )

                    if new_color_obj.pk != old_color_pk:
                        post_issue_edited = True
                        if old_color_pk in locked_colors:
                            adj_old = _apply_post_cutting_requirement_stock_delta(
                                model=model,
                                color_obj=locked_colors[old_color_pk],
                                delta_qty=-old_qty,
                                part_name=old_part,
                                old_qty=old_qty,
                                new_qty=Decimal('0'),
                                user_name=user_name,
                                new_total_planned_for_color=other_planned_old_color,
                                is_delete=True,
                                remaining_color_reqs_count=len(other_reqs_old_color),
                            )
                            if adj_old and adj_old['warehouse_stock_delta'] != Decimal('0'):
                                stock_adjusted = True
                                audit_changes.append({
                                    'field': f'stock_{old_color_pk}',
                                    'label': f"رصيد المخزن ({adj_old['color_label']})",
                                    'old': f"{fmt_dec(adj_old['old_stock'])} {adj_old['unit']}",
                                    'new': f"{fmt_dec(adj_old['new_stock'])} {adj_old['unit']}",
                                })
                        if new_color_obj.pk in locked_colors and new_qty > Decimal('0'):
                            adj_new = _apply_post_cutting_requirement_stock_delta(
                                model=model,
                                color_obj=locked_colors[new_color_obj.pk],
                                delta_qty=new_qty,
                                part_name=new_part,
                                old_qty=Decimal('0'),
                                new_qty=new_qty,
                                user_name=user_name,
                            )
                            if adj_new and adj_new['warehouse_stock_delta'] != Decimal('0'):
                                stock_adjusted = True
                                audit_changes.append({
                                    'field': f'stock_{new_color_obj.pk}',
                                    'label': f"رصيد المخزن ({adj_new['color_label']})",
                                    'old': f"{fmt_dec(adj_new['old_stock'])} {adj_new['unit']}",
                                    'new': f"{fmt_dec(adj_new['new_stock'])} {adj_new['unit']}",
                                })
                    elif new_qty != old_qty and old_color_pk in locked_colors:
                        post_issue_edited = True
                        adj_same = _apply_post_cutting_requirement_stock_delta(
                            model=model,
                            color_obj=locked_colors[old_color_pk],
                            delta_qty=new_qty - old_qty,
                            part_name=new_part,
                            old_qty=old_qty,
                            new_qty=new_qty,
                            user_name=user_name,
                            new_total_planned_for_color=(other_planned_old_color + new_qty).quantize(Decimal('0.001')),
                        )
                        if adj_same and adj_same['warehouse_stock_delta'] != Decimal('0'):
                            stock_adjusted = True
                            audit_changes.append({
                                'field': f'stock_{old_color_pk}',
                                'label': f"رصيد المخزن ({adj_same['color_label']})",
                                'old': f"{fmt_dec(adj_same['old_stock'])} {adj_same['unit']}",
                                'new': f"{fmt_dec(adj_same['new_stock'])} {adj_same['unit']}",
                            })

                if new_color_obj.pk != old_color_pk:
                    req.color = new_color_obj
                    req.unit_price_snapshot = new_color_obj.price_per_unit or 0
                req.part_name = new_part
                req.planned_quantity = float(new_qty)
                req.save()
                if new_qty != old_qty:
                    audit_changes.insert(0, {
                        'field': 'planned_quantity',
                        'label': f'كمية القماش ({new_part or "متطلب"})',
                        'old': fmt_dec(old_qty),
                        'new': fmt_dec(new_qty),
                    })
                if is_post_cutting and (new_color_obj.pk != old_color_pk or new_qty != old_qty):
                    old_stk = adj_same['old_stock'] if adj_same else (adj_old['old_stock'] if adj_old else float(to_dec(old_color_obj.quantity, Decimal('0'), places=3)))
                    new_stk = adj_same['new_stock'] if adj_same else (adj_new['new_stock'] if adj_new else float(to_dec(new_color_obj.quantity, Decimal('0'), places=3)))
                    unit_lbl = (adj_same or adj_new or adj_old or {}).get('unit') or (getattr(new_color_obj.fabric, 'unit', 'كجم') or 'كجم')
                    if adj_same:
                        net_delta = adj_same['warehouse_stock_delta']
                    else:
                        net_delta = (
                            (adj_old['warehouse_stock_delta'] if adj_old else Decimal('0'))
                            + (adj_new['warehouse_stock_delta'] if adj_new else Decimal('0'))
                        ).quantize(Decimal('0.001'))
                    color_lbl = (
                        adj_same['color_label']
                        if adj_same
                        else (adj_new['color_label'] if adj_new else f"{new_color_obj.fabric.name} - {new_color_obj.color_code}")
                    )
                    anomaly_info = {
                        'anomaly_type': 'post_cutting_fabric_edit',
                        'severity': 'critical' if (new_color_obj.pk != old_color_pk or abs(new_qty - old_qty) >= Decimal('10')) else 'high',
                        'model_item': model,
                        'material_type': 'fabric',
                        'material_id_snapshot': str(new_color_obj.pk),
                        'material_name_snapshot': color_lbl,
                        'before_payload': {
                            'target_kind': 'model_requirement',
                            'action': 'update',
                            'requirement_id': req.pk,
                            'color_id': old_color_pk,
                            'fabric_color_id': old_color_pk,
                            'fabric_color_label': f"{old_color_obj.fabric.name} - {old_color_obj.color_code}",
                            'color_code': old_color_obj.color_code,
                            'color_name': old_color_obj.color_name,
                            'fabric_name': old_color_obj.fabric.name,
                            'part_name': old_part,
                            'weight_kg': float(old_qty),
                            'before_kg': float(old_qty),
                            'unit': unit_lbl,
                            'warehouse_stock': old_stk,
                        },
                        'after_payload': {
                            'target_kind': 'model_requirement',
                            'action': 'update',
                            'requirement_id': req.pk,
                            'color_id': new_color_obj.pk,
                            'fabric_color_id': new_color_obj.pk,
                            'fabric_color_label': color_lbl,
                            'color_code': new_color_obj.color_code,
                            'color_name': new_color_obj.color_name,
                            'fabric_name': new_color_obj.fabric.name,
                            'part_name': new_part,
                            'weight_kg': float(new_qty),
                            'before_kg': float(old_qty),
                            'after_kg': float(new_qty),
                            'stock_delta_applied': True,
                            'stock_delta_kg': float(net_delta),
                            'requested_delta_kg': float(new_qty - old_qty),
                            'refund_capped': bool((adj_same or adj_old or {}).get('refund_capped')),
                            'unit': unit_lbl,
                            'warehouse_stock': new_stk,
                        },
                        'stock_delta': net_delta,
                    }
                sync_reserved_quantities()
                ledger_map = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if anomaly_info:
            record_material_anomaly(
                actor_name=user_name,
                actor_profile=getattr(request, 'user_profile', None),
                **anomaly_info,
            )

        if stock_adjusted or post_issue_edited:
            set_audit_meta(
                request,
                section='مخزن القماش',
                action_type='transaction',
                target_name=model.model_code,
                details=f"تعديل متطلب قماش بعد القص للموديل {model.model_code} ({req.part_name or 'متطلب'}): {fmt_dec(old_qty)} → {fmt_dec(req.planned_quantity)}",
                changes=audit_changes,
                include_sudo=True,
            )
        return Response(
            ModelRequirementSerializer(req, context={'request': request, 'fabric_ledger_map': ledger_map}).data
        )

    def destroy(self, request, *args, **kwargs):
        target_req = self.get_object()
        user_name = self._actor_name(request)
        adj = None
        model_code = ''
        old_qty = Decimal('0.000')
        part_name = ''
        anomaly_info = None
        is_post_cutting = False
        try:
            with transaction.atomic():
                req = (
                    ModelRequirement.objects.select_for_update(of=('self',))
                    .select_related('model', 'color', 'color__fabric')
                    .get(pk=target_req.pk)
                )
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=req.model_id)
                model_code = model.model_code
                old_qty = to_dec(req.planned_quantity, Decimal('0'), places=3)
                part_name = req.part_name or ''
                is_post_cutting = (model.status not in DESIGN_STAGES) or model.cutting_records.exists()
                if is_post_cutting and req.color_id:
                    locked_color = (
                        FabricColor.objects.select_for_update(of=('self',))
                        .select_related('fabric')
                        .get(pk=req.color_id)
                    )
                    other_reqs_same_color = list(
                        ModelRequirement.objects.select_for_update(of=('self',))
                        .filter(model=model, color_id=req.color_id)
                        .exclude(pk=req.pk)
                    )
                    other_planned_same_color = sum(
                        (to_dec(r.planned_quantity, Decimal('0'), places=3) for r in other_reqs_same_color),
                        Decimal('0.000'),
                    )
                    adj = _apply_post_cutting_requirement_stock_delta(
                        model=model,
                        color_obj=locked_color,
                        delta_qty=-old_qty,
                        part_name=part_name,
                        old_qty=old_qty,
                        new_qty=Decimal('0'),
                        user_name=user_name,
                        new_total_planned_for_color=other_planned_same_color,
                        is_delete=True,
                        remaining_color_reqs_count=len(other_reqs_same_color),
                    )
                    if old_qty > Decimal('0'):
                        wh_delta = adj['warehouse_stock_delta'] if adj else Decimal('0.000')
                        color_lbl = adj['color_label'] if adj else f"{locked_color.fabric.name} - {locked_color.color_code}"
                        anomaly_info = {
                            'anomaly_type': 'post_cutting_fabric_edit',
                            'severity': 'critical',
                            'model_item': model,
                            'material_type': 'fabric',
                            'material_id_snapshot': str(locked_color.pk),
                            'material_name_snapshot': color_lbl,
                            'before_payload': {
                                'target_kind': 'model_requirement',
                                'action': 'delete',
                                'requirement_id': req.pk,
                                'color_id': locked_color.pk,
                                'fabric_color_id': locked_color.pk,
                                'fabric_color_label': color_lbl,
                                'color_code': locked_color.color_code,
                                'color_name': locked_color.color_name,
                                'fabric_name': locked_color.fabric.name,
                                'part_name': part_name,
                                'weight_kg': float(old_qty),
                                'before_kg': float(old_qty),
                                'unit': adj['unit'] if adj else 'كجم',
                                'warehouse_stock': adj['old_stock'] if adj else 0.0,
                            },
                            'after_payload': {
                                'target_kind': 'model_requirement',
                                'action': 'delete',
                                'requirement_id': req.pk,
                                'color_id': locked_color.pk,
                                'fabric_color_id': locked_color.pk,
                                'fabric_color_label': color_lbl,
                                'color_code': locked_color.color_code,
                                'color_name': locked_color.color_name,
                                'fabric_name': locked_color.fabric.name,
                                'part_name': part_name,
                                'weight_kg': 0.0,
                                'before_kg': float(old_qty),
                                'after_kg': 0.0,
                                'stock_delta_applied': True,
                                'stock_delta_kg': float(wh_delta),
                                'requested_delta_kg': float(-old_qty),
                                'refund_capped': bool(adj.get('refund_capped')) if adj else False,
                                'unit': adj['unit'] if adj else 'كجم',
                                'warehouse_stock': adj['new_stock'] if adj else 0.0,
                            },
                            'stock_delta': wh_delta,
                        }
                req.delete()
                sync_reserved_quantities()
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if anomaly_info:
            record_material_anomaly(
                actor_name=user_name,
                actor_profile=getattr(request, 'user_profile', None),
                **anomaly_info,
            )
        if is_post_cutting and adj:
            wh_delta = adj['warehouse_stock_delta']
            set_audit_meta(
                request,
                section='مخزن القماش',
                action_type='transaction',
                target_name=model_code,
                details=(
                    f"حذف متطلب قماش بعد القص لموديل {model_code} ({part_name or adj['color_label']}) "
                    + (
                        f"مع إرجاع {fmt_dec(wh_delta)} {adj['unit']} للمخزن"
                        if wh_delta > Decimal('0')
                        else "دون إرجاع وهمي للمخزن"
                    )
                ),
                changes=[
                    {'field': 'planned_quantity', 'label': f'كمية القماش ({part_name or "متطلب"})', 'old': fmt_dec(old_qty), 'new': '0'},
                    {'field': 'stock', 'label': f"رصيد المخزن ({adj['color_label']})", 'old': f"{fmt_dec(adj['old_stock'])} {adj['unit']}", 'new': f"{fmt_dec(adj['new_stock'])} {adj['unit']}"},
                ],
                include_sudo=True,
            )
        return Response({'status': 'deleted'})


class ModelAccessoryViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'design'
    queryset = ModelAccessory.objects.select_related('model').all()
    serializer_class = ModelAccessorySerializer

    def _actor_name(self, request):
        profile = getattr(request, 'user_profile', None)
        return (
            (request.data.get('user_name') if isinstance(request.data, dict) else '')
            or (getattr(profile, 'real_name', '') if profile else '')
            or 'مسؤول التصميم'
        )

    def create(self, request, *args, **kwargs):
        data = request.data
        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            piece_cons = to_decimal(
                parse_finite_float(data.get('piece_consumption'), 'استهلاك القطعة', default=1.0, minimum=0.0),
                Decimal('1'),
                places=3,
            )
            planned_qty = to_decimal(
                parse_finite_float(data.get('planned_quantity'), 'الكمية المطلوبة للإكسسوار', default=0.0, minimum=0.0),
                Decimal('0'),
                places=3,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        m_acc = ModelAccessory.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            model=model,
            accessory_id_ref=data.get('accessory_id') or None,
            accessory_code=data.get('accessory_code') or '',
            accessory_name=(data.get('accessory_name') or data.get('name') or '').strip(),
            target_type=data.get('target_type') or 'shirt',
            piece_consumption=piece_cons,
            planned_quantity=planned_qty,
            unit=data.get('unit') or 'قطعة',
            image=clean_image_value(data.get('image') or '', 'model-accessories', 'صورة الإكسسوار'),
            # التقاط سعر الوحدة الحالي للإكسسوار وقت الربط بالموديل.
            unit_price_snapshot=_accessory_price_snapshot(data.get('accessory_id')),
            source_group_id=str(data.get('source_group_id') or '').strip()[:120],
            source_group_name=str(data.get('source_group_name') or '').strip()[:200],
        )
        sync_reserved_quantities()
        if (model.status not in DESIGN_STAGES or model.cutting_records.exists()) and planned_qty > 0:
            record_material_anomaly(
                anomaly_type='post_issue_accessory_edit',
                severity='medium',
                model_item=model,
                material_type='accessory',
                material_id_snapshot=str(m_acc.accessory_id_ref or m_acc.pk),
                material_name_snapshot=m_acc.accessory_name or m_acc.accessory_code or 'إكسسوار',
                before_payload={
                    'target_kind': 'model_accessory',
                    'action': 'create',
                    'model_accessory_id': m_acc.pk,
                    'accessory_id': m_acc.accessory_id_ref,
                    'accessory_code': m_acc.accessory_code or '',
                    'accessory_name': m_acc.accessory_name or '',
                    'planned_quantity': 0.0,
                    'issued_qty': 0.0,
                    'is_issued': False,
                    'unit': m_acc.unit or 'قطعة',
                    'warehouse_stock': 0.0,
                },
                after_payload={
                    'target_kind': 'model_accessory',
                    'action': 'create',
                    'model_accessory_id': m_acc.pk,
                    'accessory_id': m_acc.accessory_id_ref,
                    'accessory_code': m_acc.accessory_code or '',
                    'accessory_name': m_acc.accessory_name or '',
                    'planned_quantity': float(planned_qty),
                    'issued_qty': 0.0,
                    'is_issued': False,
                    'unit': m_acc.unit or 'قطعة',
                    'warehouse_stock': 0.0,
                },
                stock_delta=Decimal('0'),
                actor_name=self._actor_name(request),
                actor_profile=getattr(request, 'user_profile', None),
            )
        return Response(ModelAccessorySerializer(m_acc, context={'request': request}).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        target = self.get_object()
        data = request.data if isinstance(request.data, dict) else {}
        user_name = self._actor_name(request)
        new_image = None
        if 'image' in data:
            new_image = clean_image_value(
                data.get('image') or '', 'model-accessories', 'صورة الإكسسوار'
            )

        audit_changes = []
        stock_adjusted = False
        model_code = ''
        acc_display_name = ''
        old_qty_num = 0.0
        new_qty_num = 0.0
        anomaly_info = None

        try:
            with transaction.atomic():
                m_acc = ModelAccessory.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=m_acc.model_id)
                model_code = model.model_code
                was_issued = bool(m_acc.is_issued)
                old_acc_ref = m_acc.accessory_id_ref
                old_acc_name = m_acc.accessory_name or ''
                old_acc_code = m_acc.accessory_code or ''
                old_planned = to_decimal(m_acc.planned_quantity, Decimal('0'), places=3)
                old_issued = to_decimal(
                    m_acc.issued_quantity if m_acc.is_issued else m_acc.planned_quantity,
                    Decimal('0'),
                    places=3,
                )
                old_qty_num = float(old_issued if m_acc.is_issued else old_planned)

                new_acc_ref = (data.get('accessory_id') or None) if 'accessory_id' in data else old_acc_ref
                if 'planned_quantity' in data or 'plannedQuantity' in data:
                    raw_q = data.get('planned_quantity') if 'planned_quantity' in data else data.get('plannedQuantity')
                    new_planned = to_decimal(
                        parse_finite_float(raw_q, 'الكمية المطلوبة للإكسسوار', default=0.0, minimum=0.0),
                        Decimal('0'),
                        places=3,
                    )
                else:
                    new_planned = old_planned
                if 'piece_consumption' in data or 'pieceConsumption' in data:
                    raw_pc = data.get('piece_consumption') if 'piece_consumption' in data else data.get('pieceConsumption')
                    new_piece_cons = to_decimal(
                        parse_finite_float(raw_pc, 'استهلاك القطعة', default=1.0, minimum=0.0),
                        Decimal('1'),
                        places=3,
                    )
                else:
                    new_piece_cons = to_decimal(m_acc.piece_consumption, Decimal('1'), places=3)

                new_qty_num = float(new_planned)
                old_acc_wh = resolve_by_id(Accessory, old_acc_ref) if old_acc_ref else None
                new_acc_wh = resolve_by_id(Accessory, new_acc_ref) if new_acc_ref else None
                acc_display_name = (
                    (data.get('accessory_name') or data.get('name') or '').strip()
                    or (new_acc_wh.name if new_acc_wh else '')
                    or m_acc.accessory_name
                    or m_acc.accessory_code
                    or 'إكسسوار'
                )

                adj_old = None
                adj_new = None
                adj_same = None
                if m_acc.is_issued:
                    old_pk = old_acc_wh.pk if old_acc_wh else None
                    new_pk = new_acc_wh.pk if new_acc_wh else None
                    lock_pks = sorted({pk for pk in (old_pk, new_pk) if pk})
                    locked_map = {
                        item.pk: item
                        for item in Accessory.objects.select_for_update().filter(pk__in=lock_pks).order_by('pk')
                    }
                    if old_pk != new_pk:
                        if old_pk in locked_map and old_issued > 0:
                            adj_old = _apply_post_issue_accessory_stock_delta(
                                model=model,
                                acc_item=locked_map[old_pk],
                                delta_qty=-old_issued,
                                acc_label=m_acc.accessory_name or locked_map[old_pk].name,
                                old_qty=old_issued,
                                new_qty=Decimal('0'),
                                reason='تعديل إكسسوارات التصميم بعد الصرف (تغيير الصنف)',
                                user_name=user_name,
                            )
                            if adj_old:
                                stock_adjusted = True
                                audit_changes.append({
                                    'field': f'acc_stock_{old_pk}',
                                    'label': f"رصيد المخزن ({adj_old['acc_label']})",
                                    'old': f"{adj_old['old_stock']:g} {adj_old['unit']}",
                                    'new': f"{adj_old['new_stock']:g} {adj_old['unit']}",
                                })
                        if new_pk in locked_map and new_planned > 0:
                            adj_new = _apply_post_issue_accessory_stock_delta(
                                model=model,
                                acc_item=locked_map[new_pk],
                                delta_qty=new_planned,
                                acc_label=acc_display_name,
                                old_qty=Decimal('0'),
                                new_qty=new_planned,
                                reason='تعديل إكسسوارات التصميم بعد الصرف (تغيير الصنف)',
                                user_name=user_name,
                            )
                            if adj_new:
                                stock_adjusted = True
                                audit_changes.append({
                                    'field': f'acc_stock_{new_pk}',
                                    'label': f"رصيد المخزن ({adj_new['acc_label']})",
                                    'old': f"{adj_new['old_stock']:g} {adj_new['unit']}",
                                    'new': f"{adj_new['new_stock']:g} {adj_new['unit']}",
                                })
                    elif new_planned != old_issued and old_pk in locked_map:
                        adj_same = _apply_post_issue_accessory_stock_delta(
                            model=model,
                            acc_item=locked_map[old_pk],
                            delta_qty=new_planned - old_issued,
                            acc_label=m_acc.accessory_name or locked_map[old_pk].name,
                            old_qty=old_issued,
                            new_qty=new_planned,
                            reason='تعديل إكسسوارات التصميم بعد الصرف',
                            user_name=user_name,
                        )
                        if adj_same:
                            stock_adjusted = True
                            audit_changes.append({
                                'field': f'acc_stock_{old_pk}',
                                'label': f"رصيد المخزن ({adj_same['acc_label']})",
                                'old': f"{adj_same['old_stock']:g} {adj_same['unit']}",
                                'new': f"{adj_same['new_stock']:g} {adj_same['unit']}",
                            })

                    m_acc.issued_quantity = new_planned
                    if new_planned <= 0:
                        m_acc.is_issued = False
                        m_acc.issued_quantity = Decimal('0')

                if 'accessory_id' in data:
                    m_acc.accessory_id_ref = new_acc_ref
                    m_acc.unit_price_snapshot = _accessory_price_snapshot(new_acc_ref)
                    if new_acc_wh is not None:
                        m_acc.accessory_code = new_acc_wh.code or m_acc.accessory_code
                        m_acc.accessory_name = new_acc_wh.name or m_acc.accessory_name
                        m_acc.unit = new_acc_wh.unit or m_acc.unit
                if 'accessory_name' in data or 'name' in data:
                    clean_nm = (data.get('accessory_name') or data.get('name') or '').strip()
                    if clean_nm:
                        m_acc.accessory_name = clean_nm
                if 'accessory_code' in data:
                    m_acc.accessory_code = data.get('accessory_code') or ''
                if 'unit' in data and data.get('unit'):
                    m_acc.unit = data.get('unit')
                m_acc.planned_quantity = new_planned
                m_acc.piece_consumption = new_piece_cons
                if 'target_type' in data:
                    m_acc.target_type = data.get('target_type') or 'shirt'
                if new_image is not None:
                    m_acc.image = new_image
                m_acc.save()
                if old_qty_num != new_qty_num:
                    audit_changes.insert(0, {
                        'field': 'planned_quantity',
                        'label': f'كمية الإكسسوار ({m_acc.accessory_name})',
                        'old': f'{old_qty_num:g} {m_acc.unit}',
                        'new': f'{new_qty_num:g} {m_acc.unit}',
                    })
                is_post_stage = was_issued or (model.status not in DESIGN_STAGES) or model.cutting_records.exists()
                if is_post_stage and (old_qty_num != new_qty_num or str(old_acc_ref or '') != str(new_acc_ref or '')):
                    old_stk = adj_same['old_stock'] if adj_same else (adj_old['old_stock'] if adj_old else 0.0)
                    new_stk = adj_same['new_stock'] if adj_same else (adj_new['new_stock'] if adj_new else old_stk)
                    unit_lbl = (adj_same or adj_new or adj_old or {}).get('unit') or (m_acc.unit or 'قطعة')
                    net_delta = (
                        Decimal(str(new_stk)) - Decimal(str(old_stk))
                        if adj_same
                        else (old_issued - new_planned if was_issued else Decimal('0'))
                    )
                    anomaly_info = {
                        'anomaly_type': 'post_issue_accessory_edit',
                        'severity': 'critical' if (was_issued and (str(old_acc_ref or '') != str(new_acc_ref or '') or abs(new_qty_num - old_qty_num) >= 50)) else ('high' if was_issued else 'medium'),
                        'model_item': model,
                        'material_type': 'accessory',
                        'material_id_snapshot': str(m_acc.accessory_id_ref or m_acc.pk),
                        'material_name_snapshot': acc_display_name,
                        'before_payload': {
                            'target_kind': 'model_accessory',
                            'action': 'update',
                            'model_accessory_id': m_acc.pk,
                            'accessory_id': old_acc_ref,
                            'accessory_code': old_acc_code,
                            'accessory_name': old_acc_name or acc_display_name,
                            'planned_quantity': float(old_planned),
                            'issued_qty': float(old_issued) if was_issued else 0.0,
                            'is_issued': was_issued,
                            'unit': unit_lbl,
                            'warehouse_stock': old_stk,
                        },
                        'after_payload': {
                            'target_kind': 'model_accessory',
                            'action': 'update',
                            'model_accessory_id': m_acc.pk,
                            'accessory_id': m_acc.accessory_id_ref,
                            'accessory_code': m_acc.accessory_code or '',
                            'accessory_name': m_acc.accessory_name or acc_display_name,
                            'planned_quantity': float(new_planned),
                            'issued_qty': float(m_acc.issued_quantity) if m_acc.is_issued else 0.0,
                            'is_issued': bool(m_acc.is_issued),
                            'unit': unit_lbl,
                            'warehouse_stock': new_stk,
                        },
                        'stock_delta': net_delta,
                    }
                sync_reserved_quantities()
        except ValueError as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if anomaly_info:
            record_material_anomaly(
                actor_name=user_name,
                actor_profile=getattr(request, 'user_profile', None),
                **anomaly_info,
            )

        if stock_adjusted:
            set_audit_meta(
                request,
                section='مخزن الإكسسوارات',
                action_type='transaction',
                target_name=f'{model_code} — {acc_display_name}',
                details=(
                    f"تعديل إكسسوارات التصميم بعد الصرف لموديل {model_code} ({acc_display_name}): "
                    f"{old_qty_num:g} → {new_qty_num:g} مع تسوية رصيد المخزن تلقائياً"
                ),
                changes=audit_changes,
            )
        return Response(ModelAccessorySerializer(m_acc, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        target = self.get_object()
        user_name = self._actor_name(request)
        adj = None
        model_code = ''
        acc_name = ''
        refunded_qty = Decimal('0')
        unit_label = 'قطعة'
        anomaly_info = None

        with transaction.atomic():
            m_acc = ModelAccessory.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=m_acc.model_id)
            model_code = model.model_code
            acc_name = m_acc.accessory_name or m_acc.accessory_code or 'إكسسوار'
            unit_label = m_acc.unit or 'قطعة'
            was_issued = bool(m_acc.is_issued)
            old_planned_dec = to_decimal(m_acc.planned_quantity, Decimal('0'), places=3)
            if m_acc.is_issued:
                refunded_qty = to_decimal(
                    m_acc.issued_quantity if m_acc.issued_quantity else m_acc.planned_quantity,
                    Decimal('0'),
                    places=3,
                )
                acc_wh = resolve_by_id(Accessory, m_acc.accessory_id_ref) if m_acc.accessory_id_ref else None
                if acc_wh is not None and refunded_qty > 0:
                    locked_acc = Accessory.objects.select_for_update().get(pk=acc_wh.pk)
                    adj = _apply_post_issue_accessory_stock_delta(
                        model=model,
                        acc_item=locked_acc,
                        delta_qty=-refunded_qty,
                        acc_label=acc_name,
                        old_qty=refunded_qty,
                        new_qty=Decimal('0'),
                        reason='تعديل إكسسوارات التصميم بعد الصرف (حذف إكسسوار)',
                        user_name=user_name,
                    )
            if was_issued or model.status not in DESIGN_STAGES or model.cutting_records.exists():
                old_stk = adj['old_stock'] if adj else 0.0
                new_stk = adj['new_stock'] if adj else 0.0
                anomaly_info = {
                    'anomaly_type': 'post_issue_accessory_edit',
                    'severity': 'critical' if was_issued else 'high',
                    'model_item': model,
                    'material_type': 'accessory',
                    'material_id_snapshot': str(m_acc.accessory_id_ref or m_acc.pk),
                    'material_name_snapshot': acc_name,
                    'before_payload': {
                        'target_kind': 'model_accessory',
                        'action': 'delete',
                        'model_accessory_id': m_acc.pk,
                        'accessory_id': m_acc.accessory_id_ref,
                        'accessory_code': m_acc.accessory_code or '',
                        'accessory_name': acc_name,
                        'target_type': m_acc.target_type or 'shirt',
                        'piece_consumption': float(to_decimal(m_acc.piece_consumption, Decimal('1'), places=3)),
                        'planned_quantity': float(old_planned_dec),
                        'issued_qty': float(refunded_qty) if was_issued else 0.0,
                        'is_issued': was_issued,
                        'unit': adj['unit'] if adj else unit_label,
                        'warehouse_stock': old_stk,
                    },
                    'after_payload': {
                        'target_kind': 'model_accessory',
                        'action': 'delete',
                        'model_accessory_id': m_acc.pk,
                        'accessory_id': m_acc.accessory_id_ref,
                        'accessory_code': m_acc.accessory_code or '',
                        'accessory_name': acc_name,
                        'planned_quantity': 0.0,
                        'issued_qty': 0.0,
                        'is_issued': False,
                        'unit': adj['unit'] if adj else unit_label,
                        'warehouse_stock': new_stk,
                    },
                    'stock_delta': Decimal(str(new_stk)) - Decimal(str(old_stk)),
                }
            m_acc.delete()
            sync_reserved_quantities()

        if anomaly_info:
            record_material_anomaly(
                actor_name=user_name,
                actor_profile=getattr(request, 'user_profile', None),
                **anomaly_info,
            )

        if adj:
            set_audit_meta(
                request,
                section='مخزن الإكسسوارات',
                action_type='transaction',
                target_name=f'{model_code} — {acc_name}',
                details=(
                    f"تعديل إكسسوارات التصميم بعد الصرف (حذف إكسسوار): إرجاع {float(refunded_qty):g} {adj['unit']} "
                    f"من ({acc_name}) للمخزن لموديل {model_code} "
                    f"(الرصيد: {adj['old_stock']:g} → {adj['new_stock']:g} {adj['unit']})"
                ),
                changes=[
                    {'field': 'model_code', 'label': 'كود الموديل', 'old': model_code, 'new': model_code},
                    {'field': 'accessory_name', 'label': 'الإكسسوار المحذوف', 'old': acc_name, 'new': 'محذوف'},
                    {'field': 'refunded_quantity', 'label': 'الكمية المرتجعة للمخزن', 'old': f'{float(refunded_qty):g} {adj["unit"]}', 'new': '0'},
                    {'field': 'stock', 'label': f"رصيد المخزن ({adj['acc_label']})", 'old': f"{adj['old_stock']:g} {adj['unit']}", 'new': f"{adj['new_stock']:g} {adj['unit']}"},
                    {'field': 'reason', 'label': 'السبب', 'old': '—', 'new': 'تعديل إكسسوارات التصميم بعد الصرف'},
                ],
            )
        return Response({'status': 'deleted', 'refunded': bool(adj), 'refunded_quantity': float(refunded_qty) if adj else 0.0})


class ModelSecondaryRequirementViewSet(BasePermViewSet):
    """
    إدارة المتطلبات الثانوية للموديلات (مستقلة عن الأسمبلي والأمبالاج):
      - GET  /api/model-secondary-requirements/
      - GET  /api/model-secondary-requirements/<model_id>/
      - PATCH / PUT /api/model-secondary-requirements/<model_id>/
    يُنشئ السجل تلقائياً عند القراءة/التحديث، ويُزامن PackagingRequirement وجاهزية الموديلات تلقائياً،
    ويسجل كل تعديل تفصيلياً في AuditLog.
    """
    permission_classes = [CanAccessModelSecondaryRequirements]
    queryset = ModelSecondaryRequirement.objects.select_related('model').all()
    serializer_class = ModelSecondaryRequirementSerializer
    http_method_names = ['get', 'patch', 'put', 'head', 'options']

    _FIELD_LABELS = {
        'photo_status': 'حالة التصوير',
        'photo_sent_qty': 'عدد القطع الخارجة للتصوير',
        'photo_studio_name': 'اسم المصور / الاستوديو',
        'photo_sent_date': 'تاريخ الخروج للتصوير',
        'photo_received_date': 'تاريخ استلام التصوير',
        'photo_received_qty': 'العدد المستلم من التصوير',
        'photo_notes': 'ملاحظات التصوير',
        'photo_paper_status': 'حالة ورق التصوير',
        'photo_paper_printer_name': 'اسم المطبعة (ورق التصوير)',
        'photo_paper_requested_qty': 'العدد المطلوب/المرسل (ورق التصوير)',
        'photo_paper_sent_date': 'تاريخ إرسال ورق التصوير',
        'photo_paper_received_date': 'تاريخ استلام ورق التصوير',
        'photo_paper_received_qty': 'العدد المستلم (ورق التصوير)',
        'photo_paper_notes': 'ملاحظات ورق التصوير',
        'barcode_status': 'حالة الباركود',
        'barcode_requested_qty': 'العدد المطلوب/المطبوع (الباركود)',
        'barcode_ordered_date': 'تاريخ طلب/طباعة الباركود',
        'barcode_received_date': 'تاريخ استلام الباركود',
        'barcode_notes': 'ملاحظات الباركود',
        'cards_status': 'حالة الكروت',
        'cards_printer_name': 'اسم الموظف (الكروت)',
        'cards_requested_qty': 'العدد المطلوب/المطبوع (الكروت)',
        'cards_ordered_date': 'تاريخ طلب الكروت',
        'cards_received_date': 'تاريخ استلام الكروت',
        'cards_received_qty': 'العدد المستلم (الكروت)',
        'cards_notes': 'ملاحظات الكروت',
    }

    _STATUS_FIELDS = ('photo_status', 'photo_paper_status', 'barcode_status', 'cards_status')
    _INT_FIELDS = (
        'photo_sent_qty', 'photo_received_qty',
        'photo_paper_requested_qty', 'photo_paper_received_qty',
        'barcode_requested_qty',
        'cards_requested_qty', 'cards_received_qty',
    )
    _DATE_FIELDS = (
        'photo_sent_date', 'photo_received_date',
        'photo_paper_sent_date', 'photo_paper_received_date',
        'barcode_ordered_date', 'barcode_received_date',
        'cards_ordered_date', 'cards_received_date',
    )
    _TEXT_FIELDS = (
        'photo_studio_name', 'photo_notes',
        'photo_paper_printer_name', 'photo_paper_notes',
        'barcode_notes',
        'cards_printer_name', 'cards_notes',
    )

    def _resolve_target_requirement(self, lookup_value):
        model = resolve_by_id(ModelItem, lookup_value)
        if model is not None and not model.is_deleted:
            return get_or_create_secondary_requirement(model)
        existing = resolve_by_id(ModelSecondaryRequirement, lookup_value)
        if existing is not None and existing.model and not existing.model.is_deleted:
            return existing
        raise Http404('الموديل غير موجود')

    def get_object(self):
        lookup = self.kwargs.get(self.lookup_field or 'pk')
        return self._resolve_target_requirement(lookup)

    def list(self, request, *args, **kwargs):
        active_models = list(
            ModelItem.objects.filter(is_deleted=False).order_by('-created_at', '-id')
        )
        existing_by_model_pk = {
            sr.model_id: sr
            for sr in ModelSecondaryRequirement.objects.select_related('model').filter(
                model__is_deleted=False
            )
        }
        results = []
        for model in active_models:
            sr = existing_by_model_pk.get(model.pk)
            if sr is None:
                sr = get_or_create_secondary_requirement(model)
                existing_by_model_pk[model.pk] = sr
            results.append(sr)

        search = (request.query_params.get('search') or request.query_params.get('q') or '').strip().lower()
        if search:
            results = [
                sr for sr in results
                if search in (sr.model.model_code or '').lower()
                or search in (sr.model.model_type or '').lower()
            ]
        model_id_param = (request.query_params.get('model_id') or '').strip()
        if model_id_param:
            target_model = resolve_by_id(ModelItem, model_id_param)
            if target_model is not None:
                results = [sr for sr in results if sr.model_id == target_model.pk]
            else:
                results = []

        return Response(
            ModelSecondaryRequirementSerializer(results, many=True, context={'request': request}).data
        )

    def retrieve(self, request, *args, **kwargs):
        sr = self.get_object()
        return Response(ModelSecondaryRequirementSerializer(sr, context={'request': request}).data)

    def _format_val_for_audit(self, field, value):
        if field in self._STATUS_FIELDS:
            return SECONDARY_REQ_STATUS_LABELS.get(str(value or 'not_started'), str(value or '—'))
        if value in (None, ''):
            return '—'
        if isinstance(value, date):
            return value.isoformat()
        return str(value)

    def update(self, request, *args, **kwargs):
        target = self.get_object()
        data = dict(request.data) if isinstance(request.data, dict) else {}
        if 'cards_employee_name' in data and 'cards_printer_name' not in data:
            data['cards_printer_name'] = data.get('cards_employee_name')
        profile = getattr(request, 'user_profile', None)
        user_name = (
            (data.get('user_name') or '').strip()
            or (getattr(profile, 'real_name', '') if profile else '')
            or 'مسؤول المتطلبات الثانوية'
        )

        changes = []
        with transaction.atomic():
            sr = ModelSecondaryRequirement.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
            model = sr.model

            for field in self._STATUS_FIELDS:
                if field in data:
                    val = str(data.get(field) or 'not_started').strip()
                    if val not in SECONDARY_REQ_STATUS_KEYS:
                        return Response(
                            {'detail': f'حالة غير صالحة للحقل {self._FIELD_LABELS.get(field, field)}'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    old_val = getattr(sr, field)
                    if old_val != val:
                        setattr(sr, field, val)
                        changes.append({
                            'field': field,
                            'label': self._FIELD_LABELS[field],
                            'old': self._format_val_for_audit(field, old_val),
                            'new': self._format_val_for_audit(field, val),
                        })

            for field in self._INT_FIELDS:
                if field in data:
                    raw = data.get(field)
                    try:
                        val = 0 if raw in (None, '') else max(0, int(parse_finite_float(raw, self._FIELD_LABELS[field], default=0, minimum=0)))
                    except ValueError as exc:
                        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
                    old_val = int(getattr(sr, field) or 0)
                    if old_val != val:
                        setattr(sr, field, val)
                        changes.append({
                            'field': field,
                            'label': self._FIELD_LABELS[field],
                            'old': str(old_val),
                            'new': str(val),
                        })

            for field in self._DATE_FIELDS:
                if field in data:
                    raw = data.get(field)
                    if raw in (None, ''):
                        val = None
                    elif isinstance(raw, date):
                        val = raw
                    else:
                        val = parse_date(str(raw).strip()[:10])
                        if val is None:
                            return Response(
                                {'detail': f'تاريخ غير صالح للحقل {self._FIELD_LABELS[field]}'},
                                status=status.HTTP_400_BAD_REQUEST,
                            )
                    old_val = getattr(sr, field)
                    if old_val != val:
                        setattr(sr, field, val)
                        changes.append({
                            'field': field,
                            'label': self._FIELD_LABELS[field],
                            'old': self._format_val_for_audit(field, old_val),
                            'new': self._format_val_for_audit(field, val),
                        })

            for field in self._TEXT_FIELDS:
                if field in data:
                    val = str(data.get(field) or '').strip()
                    old_val = str(getattr(sr, field) or '').strip()
                    if old_val != val:
                        setattr(sr, field, val)
                        changes.append({
                            'field': field,
                            'label': self._FIELD_LABELS[field],
                            'old': old_val or '—',
                            'new': val or '—',
                        })

            sr.save()
            pkg_req = sync_packaging_requirement_from_secondary(sr)

            if changes:
                now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
                summary_text = ' | '.join(f"{c['label']}: {c['old']} → {c['new']}" for c in changes[:6])
                ModelTimeline.objects.create(
                    model=model,
                    stage='المتطلبات الثانوية للموديل',
                    title='تحديث المتطلبات الثانوية للموديل',
                    notes=summary_text,
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'model_secondary_requirements',
                        'record_id': get_ext_id(sr),
                        'changes': changes,
                        'operator_name': user_name,
                    },
                )

        set_audit_meta(
            request,
            section='المتطلبات الثانوية للموديلات',
            action_type='update',
            target_name=sr.model.model_code,
            details=(
                f"تحديث المتطلبات الثانوية للموديل {sr.model.model_code}: "
                + (' | '.join(f"{c['label']}: {c['old']} → {c['new']}" for c in changes[:5]) if changes else 'حفظ بدون تغييرات')
            ),
            changes=changes,
        )
        return Response({
            **ModelSecondaryRequirementSerializer(sr, context={'request': request}).data,
            'packagingRequirement': PackagingRequirementSerializer(pkg_req).data if pkg_req else None,
        })

    def partial_update(self, request, *args, **kwargs):
        return self.update(request, *args, **kwargs)


class ModelStageRollbackLogViewSet(viewsets.ReadOnlyModelViewSet):
    """قراءة سجل عمليات التراجع عن مراحل الموديلات (دائم — قراءة فقط)."""
    queryset = ModelStageRollbackLog.objects.select_related('model_item').all()
    serializer_class = ModelStageRollbackLogSerializer
    permission_classes = [CanRollbackModelStage]

    def get_queryset(self):
        qs = super().get_queryset()
        q = (self.request.query_params.get('q') or '').strip()
        if q:
            qs = qs.filter(
                Q(model_code__icontains=q)
                | Q(reason__icontains=q)
                | Q(performed_by__icontains=q)
            )
        model_code = (self.request.query_params.get('model_code') or '').strip()
        if model_code:
            qs = qs.filter(model_code__iexact=model_code)
        return qs



