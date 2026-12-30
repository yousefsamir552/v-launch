import os
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone
from django.utils.dateparse import parse_date
from .models import (
    SystemSetting, GlobalSettings, Role, UserProfile, SizeDef, Supplier, Workshop,
    Fabric, FabricColor, FabricTransaction,
    AccessoryType, Accessory, AccessoryTransaction,
    ModelItem, ModelRequirement, ModelAccessory, ModelTimeline,
    CuttingRecord, QCRecord, PrintDispatch,
    SewingDispatch, AppNotification, InternalMessage, AuditLog,
    COMPOSITION_TO_PARTS, DEFAULT_GARMENT_COMPOSITION,
    PackagingRequirement, ModelSecondaryRequirement, FinishingRecord, FinishingDailyProductionEntry,
    AssemblyStageRecord, AssemblyDailyProductionEntry,
    PackagingMaterialRule, PackagingMaterialSizeRule, PackagingMaterialTransaction,
    PACKAGING_MATERIAL_LABELS, PACKAGING_MATERIAL_EMOJI,
    PACKAGING_STEP_ORDER, PACKAGING_STEP_LABELS, ASSEMBLY_STAGE_LABELS,
    PART_STAGE_ORDER, PART_STAGE_LABELS, PART_STAGE_TO_STATUS,
)
from .serializers import resolve_by_id


# ---------------------------------------------------------------------------
# Garment part helpers (تيشرت / بنطلون / جاكيت / قطعة واحدة)
# 'shirt' is the canonical key for تيشرت (legacy code already uses it).
# ---------------------------------------------------------------------------
PART_ORDER = ['shirt', 'pants', 'jacket', 'single']
PART_LABELS = {
    'shirt': 'تيشرت',
    'pants': 'بنطلون',
    'jacket': 'جاكيت',
    'single': 'قطعة واحدة',
}
PART_ALIASES = {
    'tshirt': 'shirt', 't-shirt': 'shirt', 'tee': 'shirt', 'shirt': 'shirt',
    'قميص': 'shirt', 'تيشرت': 'shirt', 'تيشيرت': 'shirt', 'تي شيرت': 'shirt',
    'pants': 'pants', 'pant': 'pants', 'trouser': 'pants', 'trousers': 'pants',
    'بنطلون': 'pants', 'بنطال': 'pants',
    'jacket': 'jacket', 'جاكيت': 'jacket', 'معطف': 'jacket',
    'single': 'single', 'كامل': 'single', 'قطعة واحدة': 'single', 'قطعه واحده': 'single',
}
REAL_PARTS = ('shirt', 'pants', 'jacket')
QC_STAGE_RANK = {'before_print': 1, 'after_print': 2, 'after_sewing': 3}

# المراحل التي تُعتبر "بعد المكن": عندها يُعتمد عدد الفحص النهائي (QC after sewing)
# في حساب الأطقم التامة بدلاً من عدد القص فقط.
FINISHED_PART_STAGES = (
    'qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dest', 'completed',
)
FINISHED_STATUSES = {
    'العد بعد المكن',
    'في التشطيب',
    'في المكواة',
    'في التعبئة والتغليف',
    'جاهز للدَست',
    'مخزن الإنتاج التام',
    'مكتمل الإنتاج',
}



from .services_pipeline import *
from .services_pipeline import _stage_index, _model_reached_finished_stage
from .services_schema_seed import *

QC_STAGE_TO_REQUIRED_PART_STAGE = {
    'before_print': 'qc_before_print',
    'after_print': 'qc_after_print',
    'after_sewing': 'qc_after_sewing',
}
QC_STAGE_ARABIC_LABELS = {
    'before_print': 'العد قبل الطباعة',
    'after_print': 'العد بعد الطباعة',
    'after_sewing': 'العد بعد المكن',
}


def validate_qc_stage_progression(model, stage, parts, *, routing_piece=None, routing_step_index=None):
    """يتحقق من أن القطع وصلت فعلياً إلى مرحلة الفرز المطلوبة (يمنع القفز من القص للتشطيب/المكن
    ويمنع تسجيل عد بعد الطباعة أو بعد المكن لقطعة لم تدخل المطبعة أو ورشة المكن فعلياً)."""
    if stage not in QC_STAGE_TO_REQUIRED_PART_STAGE:
        raise ValueError('مرحلة الفرز غير معروفة')
    if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom' and routing_piece is not None:
        from django.db.models import Q as _Q
        from .services_routing import get_piece_ordered_steps
        required_key = QC_STAGE_TO_REQUIRED_PART_STAGE[stage]
        stage_label = QC_STAGE_ARABIC_LABELS.get(stage, stage)
        steps = get_piece_ordered_steps(routing_piece)
        cur_idx = int(routing_piece.current_step_index or 1)
        matched_step = None
        if routing_step_index is not None:
            target_idx = int(routing_step_index)
            matched_step = next(
                (s for s in steps if int(s.step_index) == target_idx and s.stage_key == required_key),
                None,
            )
            if matched_step is None:
                raise ValueError(
                    f"الخطوة رقم {target_idx} للقطعة «{routing_piece.name}» لا تطابق مرحلة ({stage_label})."
                )
            if cur_idx < target_idx:
                raise ValueError(
                    f"القطعة «{routing_piece.name}» لم تصل بعد إلى مرحلة ({stage_label}) في الخطوة #{target_idx}."
                )
        else:
            matching_steps = [s for s in steps if s.stage_key == required_key]
            if not matching_steps:
                raise ValueError(
                    f"القطعة «{routing_piece.name}» لا تحتوي على مرحلة ({stage_label}) في خط سيرها."
                )
            if cur_idx < min(int(s.step_index) for s in matching_steps):
                raise ValueError(
                    f"القطعة «{routing_piece.name}» لم تصل بعد إلى مرحلة ({stage_label})."
                )
            matched_step = matching_steps[0]

        if stage == 'after_print':
            print_qs = PrintDispatch.objects.filter(model=model, routing_piece=routing_piece)
            if matched_step is not None and int(getattr(matched_step, 'cycle_number', 1) or 1) > 1:
                has_print = print_qs.filter(cycle_number=int(matched_step.cycle_number)).exists()
            else:
                has_print = print_qs.exists()
            if not has_print:
                raise ValueError(
                    f"لا يمكن تسجيل ({stage_label}) للقطعة «{routing_piece.name}» لأنها لم تدخل المطبعة فعلياً "
                    f"(لا توجد إرسالية طباعة/تطريز مسجلة لها)."
                )
        elif stage == 'after_sewing':
            if routing_piece.group_id:
                has_sewing = SewingDispatch.objects.filter(model=model).filter(
                    _Q(routing_group_id=routing_piece.group_id) | _Q(routing_piece=routing_piece)
                ).exists()
            else:
                has_sewing = SewingDispatch.objects.filter(
                    model=model, routing_piece=routing_piece
                ).exists()
            if not has_sewing:
                raise ValueError(
                    f"لا يمكن تسجيل ({stage_label}) للقطعة «{routing_piece.name}» لأنها لم تدخل ورشة المكن فعلياً "
                    f"(لا توجد إرسالية خياطة مسجلة لها)."
                )
        return

    if (model.status or '') in DESIGN_STAGES:
        raise ValueError('لا يمكن تسجيل الفرز لموديل ما زال في مرحلة التصميم')
    seed_part_stages_from_status(model)
    stages = get_part_stages(model)
    required_stage = QC_STAGE_TO_REQUIRED_PART_STAGE[stage]
    required_idx = _stage_index(required_stage)
    stage_label = QC_STAGE_ARABIC_LABELS.get(stage, stage)
    normalized_parts = [normalize_part_key(raw_part) for raw_part in (parts or ['shirt'])]
    not_ready = []
    for part in normalized_parts:
        cur = stages.get(part, 'cutting')
        if _stage_index(cur) < required_idx:
            not_ready.append(f"{PART_LABELS.get(part, part)} ({PART_STAGE_LABELS.get(cur, cur)})")
    if not_ready:
        raise ValueError(
            f"لا يمكن تسجيل ({stage_label}) قبل وصول القطع إلى المرحلة المطلوبة: {' / '.join(not_ready)}"
        )

    if stage == 'after_print':
        dispatched_print_parts = {
            normalize_part_key(d.piece_type or d.piece_label or 'shirt')
            for d in PrintDispatch.objects.filter(model=model).only('piece_type', 'piece_label')
        }
        missing_print = [
            PART_LABELS.get(part, part)
            for part in dict.fromkeys(normalized_parts)
            if part not in dispatched_print_parts
        ]
        if missing_print:
            raise ValueError(
                f"لا يمكن تسجيل ({stage_label}) لأن القطع التالية لم تدخل المطبعة فعلياً "
                f"(لا توجد إرسالية طباعة/تطريز مسجلة): {' / '.join(missing_print)}"
            )
    elif stage == 'after_sewing':
        dispatched_sewing_parts = {
            normalize_part_key(d.piece_type or d.piece_label or 'shirt')
            for d in SewingDispatch.objects.filter(model=model).only('piece_type', 'piece_label')
        }
        missing_sewing = [
            PART_LABELS.get(part, part)
            for part in dict.fromkeys(normalized_parts)
            if part not in dispatched_sewing_parts
        ]
        if missing_sewing:
            raise ValueError(
                f"لا يمكن تسجيل ({stage_label}) لأن القطع التالية لم تدخل ورشة المكن فعلياً "
                f"(لا توجد إرسالية خياطة مسجلة): {' / '.join(missing_sewing)}"
            )


def parse_qc_nonneg_int(value, field_label='الكمية', default=0):
    """يحول مدخل كمية الفرز إلى عدد صحيح غير سالب أو يرفع ValueError برسالة عربية واضحة."""
    if value is None:
        return default
    if isinstance(value, bool):
        raise ValueError(f'{field_label} يجب أن تكون رقماً صحيحاً غير سالب')
    if isinstance(value, int):
        if value < 0:
            raise ValueError(f'{field_label} لا يمكن أن تكون سالبة')
        return value
    raw = str(value).strip()
    if raw == '':
        return default
    try:
        dec = Decimal(raw)
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError(f'{field_label} غير صالحة: "{raw}"')
    if not dec.is_finite() or dec < 0 or dec != dec.to_integral_value():
        raise ValueError(f'{field_label} يجب أن تكون رقماً صحيحاً غير سالب')
    return int(dec)


def upsert_qc_record(
    model,
    *,
    stage,
    part_type,
    color_name,
    size,
    pieces_cut,
    good_qty,
    defect_qty,
    notes='',
    can_write_notes=True,
    checked_by='مراقب الجودة',
    created_at_str='',
    client_id=None,
    routing_piece=None,
    routing_step_index=None,
    cycle_number=1,
):
    """حفظ/تحديث ذرّي آمن لخلية QCRecord يحترم قيود التفرد (التقليدي وخط السير الديناميكي) دون الكتابة فوق الدورات السابقة."""
    clean_stage = str(stage or 'before_print').strip()
    if clean_stage not in QC_STAGE_TO_REQUIRED_PART_STAGE:
        raise ValueError('مرحلة الفرز غير معروفة')

    clean_part = normalize_part_key(part_type or 'shirt')
    clean_color = str(color_name or '').strip()[:150]
    clean_size = str(size or '').strip()[:50]
    clean_checker = (str(checked_by or '').strip() or 'مراقب الجودة')[:150]
    clean_ts = (str(created_at_str or '').strip() or timezone.now().strftime('%Y-%m-%d %H:%M'))[:100]
    clean_notes = str(notes or '').strip()
    clean_cut = max(0, int(pieces_cut or 0))
    clean_good = max(0, int(good_qty or 0))
    clean_defect = max(0, int(defect_qty or 0))
    clean_cycle = max(1, int(cycle_number or 1))

    if routing_piece is not None:
        resolved_step_idx = (
            int(routing_step_index)
            if routing_step_index is not None
            else int(getattr(routing_piece, 'current_step_index', 1) or 1)
        )
        lookup = {
            'model': model,
            'stage': clean_stage,
            'routing_piece': routing_piece,
            'routing_step_index': resolved_step_idx,
            'cycle_number': clean_cycle,
            'color_name': clean_color,
            'size': clean_size,
        }
    else:
        resolved_step_idx = None
        lookup = {
            'model': model,
            'stage': clean_stage,
            'part_type': clean_part,
            'routing_piece__isnull': True,
            'color_name': clean_color,
            'size': clean_size,
        }

    matches = list(QCRecord.objects.select_for_update().filter(**lookup).order_by('id'))
    if matches:
        rec = matches[0]
        if len(matches) > 1:
            extra_ids = [dup.pk for dup in matches[1:]]
            QCRecord.objects.filter(pk__in=extra_ids).delete()
        rec.pieces_cut = clean_cut
        rec.counted_pieces = clean_good
        rec.defect_pieces = clean_defect
        if can_write_notes:
            rec.notes = clean_notes
        rec.checked_by = clean_checker
        rec.created_at_str = clean_ts
        rec.save()
        return rec

    clean_client_id = str(client_id).strip()[:100] if client_id else None
    if clean_client_id == '':
        clean_client_id = None

    try:
        with transaction.atomic():
            return QCRecord.objects.create(
                client_id=clean_client_id,
                model=model,
                stage=clean_stage,
                part_type=clean_part,
                routing_piece=routing_piece,
                routing_step_index=resolved_step_idx,
                cycle_number=clean_cycle,
                color_name=clean_color,
                size=clean_size,
                pieces_cut=clean_cut,
                counted_pieces=clean_good,
                defect_pieces=clean_defect,
                notes=clean_notes if can_write_notes else '',
                checked_by=clean_checker,
                created_at_str=clean_ts,
            )
    except IntegrityError:
        # في حال تزامن طلبين على نفس الخلية في نفس اللحظة: نحدّث السجل الفائز بدلاً من رمي 500.
        rec = QCRecord.objects.select_for_update().filter(**lookup).order_by('id').first()
        if rec is None:
            raise
        rec.pieces_cut = clean_cut
        rec.counted_pieces = clean_good
        rec.defect_pieces = clean_defect
        if can_write_notes:
            rec.notes = clean_notes
        rec.checked_by = clean_checker
        rec.created_at_str = clean_ts
        rec.save()
        return rec


def _append_receive_note(existing_notes, clean_notes):
    """يلحق ملاحظة الاستلام دون تكرارها إن كانت مسجلة بالفعل."""
    if not clean_notes:
        return existing_notes
    base = (existing_notes or '').strip()
    marker = f"استلام: {clean_notes}"
    if not base:
        return marker
    if base == clean_notes or base.endswith(marker) or f"| {marker}" in base:
        return base
    return f"{base} | {marker}"


def dispatch_model_to_sewing_service(
    model_id, workshop_name, pieces_count, expected_delivery_date,
    notes=None, user_name='مدير الإنتاج', piece_type='shirt', piece_label=None, client_id=None,
    cost_per_piece=0.0, total_cost=None, workshop=None, allow_over_limit=False,
    routing_group_id=None, routing_piece_id=None,
):
    """
    Records sewing dispatch and moves model into sewing stage with independent piece tracking.
    Supports both legacy models and dynamic routing (routing_mode == 'custom') with strict
    group convergence before sewing.
    """
    model = resolve_by_id(ModelItem, model_id)
    if not model:
        raise ValueError("الموديل غير موجود")
    resolved_label = piece_label or PART_LABELS.get(piece_type, piece_type or 'قطعة')
    unit_cost, _ = resolve_cost_values(cost_per_piece, None, pieces_count=0)
    # القاعدة المحاسبية المؤكدة: تكلفة تشغيل المكن تُحسب دائماً على القطع المستلمة فعلياً
    # (وعند الإرسال يكون المستلم 0، وتُحدَّث تلقائياً عند كل دفعة استلام).
    total_work_cost = 0.0
    over_limit_meta = None
    routing_group = None
    routing_piece = None

    with transaction.atomic():
        model = ModelItem.objects.select_for_update().get(pk=model.pk)
        is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'

        if is_custom:
            from django.db.models import Sum as _Sum
            from .models_production import ModelRoutingGroup, ModelRoutingPiece
            from .services_routing import (
                ROUTING_STAGE_LABELS,
                get_piece_current_step,
                get_piece_ordered_steps,
                get_routing_group_expected_quantity,
                get_routing_piece_expected_quantity,
                get_sewing_ready_units,
                sync_custom_model_status,
            )

            if routing_group_id is not None:
                routing_group = ModelRoutingGroup.objects.filter(
                    pk=int(routing_group_id), model_item=model
                ).first()
                if not routing_group:
                    raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
            elif routing_piece_id is not None:
                routing_piece = ModelRoutingPiece.objects.select_for_update().filter(
                    pk=int(routing_piece_id), model_item=model
                ).first()
                if not routing_piece:
                    raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')
                if routing_piece.group_id is not None:
                    parent_grp = ModelRoutingGroup.objects.filter(pk=routing_piece.group_id).only('name').first()
                    grp_label = parent_grp.name if parent_grp else 'المجموعة'
                    raise ValueError(
                        f'القطعة «{routing_piece.name}» تنتمي للمجموعة «{grp_label}» ولا يمكن إرسالها منفردة للمكن؛ '
                        f'يُرسل كارت المجموعة «{grp_label}» كاملاً بعد وصول جميع أجزائها.'
                    )
            else:
                # ربط تلقائي بالوحدة الجاهزة المطابقة بالاسم أو الوحدة الوحيدة الجاهزة
                units_info = get_sewing_ready_units(model)
                ready_units = units_info.get('ready_units') or []
                waiting_groups = units_info.get('waiting_groups') or []
                norm_target = str(piece_label or piece_type or '').strip().lower()
                matched_unit = next(
                    (
                        u for u in ready_units
                        if norm_target and (
                            (u.get('name') or '').strip().lower() == norm_target
                            or (u.get('garment_type') or '').strip().lower() == norm_target
                        )
                    ),
                    ready_units[0] if len(ready_units) == 1 else None,
                )
                if matched_unit is not None:
                    if matched_unit.get('routing_group_id'):
                        routing_group = ModelRoutingGroup.objects.filter(
                            pk=matched_unit['routing_group_id'], model_item=model
                        ).first()
                    elif matched_unit.get('routing_piece_id'):
                        routing_piece = ModelRoutingPiece.objects.select_for_update().filter(
                            pk=matched_unit['routing_piece_id'], model_item=model
                        ).first()
                else:
                    matched_wait = next(
                        (
                            wg for wg in waiting_groups
                            if norm_target and (
                                (wg.get('name') or '').strip().lower() == norm_target
                                or (wg.get('garment_type') or '').strip().lower() == norm_target
                            )
                        ),
                        waiting_groups[0] if waiting_groups else None,
                    )
                    if matched_wait is not None:
                        pending_desc = '، '.join(
                            f"{pp['name']} ({pp['current_step_label']})"
                            for pp in (matched_wait.get('pending_pieces') or [])
                        )
                        raise ValueError(
                            f"المجموعة «{matched_wait['name']}» غير جاهزة للمكن بعد؛ بانتظار اكتمال: {pending_desc}"
                        )
                    raise ValueError('لا توجد مجموعات أو قطع جاهزة للمكن حالياً لهذا الموديل.')

            if routing_group is not None:
                locked_grp_pieces = list(
                    ModelRoutingPiece.objects.select_for_update()
                    .filter(model_item=model, group_id=routing_group.pk)
                    .order_by('sort_order', 'id')
                )
                if not locked_grp_pieces:
                    raise ValueError(f'المجموعة «{routing_group.name}» لا تحتوي على قطع معرفة في خط السير.')
                not_ready_desc = []
                for gp in locked_grp_pieces:
                    steps = get_piece_ordered_steps(gp)
                    cur_step = get_piece_current_step(gp, steps=steps)
                    if cur_step is None or cur_step.stage_key != 'sewing':
                        lbl = (
                            cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                            if cur_step is not None
                            else 'مكتمل'
                        )
                        not_ready_desc.append(f'{gp.name} ({lbl})')
                if not_ready_desc:
                    raise ValueError(
                        f"لا يمكن إرسال المجموعة «{routing_group.name}» للمكن قبل وصول جميع أجزائها؛ "
                        f"بانتظار: {'، '.join(not_ready_desc)}"
                    )
                part_cut = get_routing_group_expected_quantity(
                    routing_group, 'sewing', pieces=locked_grp_pieces
                )
                if part_cut <= 0:
                    part_cut = int(model.total_cut_pieces or 0)
                if part_cut <= 0:
                    raise ValueError('لا يمكن إرسال الموديل لورشة المكن قبل تسجيل كميات القص الفعلية.')
                already_sent = int(
                    SewingDispatch.objects.filter(model=model, routing_group_id=routing_group.pk)
                    .aggregate(total=_Sum('pieces_count'))['total'] or 0
                )
                resolved_label = (piece_label or '').strip() or routing_group.name[:100]
                piece_type = (
                    (piece_type or '').strip()[:100]
                    if (piece_type and piece_type not in ('shirt', 'pants', 'jacket', 'single'))
                    else (routing_group.name or piece_type or 'shirt')[:100]
                )
            else:
                steps = get_piece_ordered_steps(routing_piece)
                cur_step = get_piece_current_step(routing_piece, steps=steps)
                if cur_step is None or cur_step.stage_key != 'sewing':
                    lbl = (
                        cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                        if cur_step is not None
                        else 'مكتمل'
                    )
                    raise ValueError(
                        f'القطعة «{routing_piece.name}» ليست في مرحلة المكن حالياً (الموقع الحالي: {lbl}).'
                    )
                part_cut = get_routing_piece_expected_quantity(
                    routing_piece, int(cur_step.step_index)
                )
                if part_cut <= 0:
                    part_cut = int(model.total_cut_pieces or 0)
                if part_cut <= 0:
                    raise ValueError('لا يمكن إرسال الموديل لورشة المكن قبل تسجيل كميات القص الفعلية.')
                already_sent = int(
                    SewingDispatch.objects.filter(
                        model=model,
                        routing_piece_id=routing_piece.pk,
                        routing_group__isnull=True,
                    ).aggregate(total=_Sum('pieces_count'))['total'] or 0
                )
                resolved_label = (piece_label or '').strip() or routing_piece.name[:100]
                piece_type = (
                    (piece_type or '').strip()[:100]
                    if (piece_type and piece_type not in ('shirt', 'pants', 'jacket', 'single'))
                    else (routing_piece.name or piece_type or 'shirt')[:100]
                )

            remaining_allowed = max(0, part_cut - already_sent)
            if already_sent + int(pieces_count) > part_cut:
                if not allow_over_limit:
                    raise ValueError(
                        f'إجمالي القطع المرسلة للمكن ({already_sent + int(pieces_count)}) يتجاوز الكمية الجاهزة ({part_cut})؛ '
                        f'المتاح للإرسال حالياً: {remaining_allowed} قطعة.'
                    )
                over_limit_meta = {
                    'part_cut': part_cut,
                    'already_sent': already_sent,
                    'remaining_allowed': remaining_allowed,
                    'requested_pieces': int(pieces_count),
                    'new_total_sent': already_sent + int(pieces_count),
                    'over_by': (already_sent + int(pieces_count)) - part_cut,
                }

            model.sewing_workshop = workshop_name
            model.sewing_expected_date = expected_delivery_date
            model.sewing_pieces_count = pieces_count
        else:
            if (model.status or '').strip() in ('مرحلة التصميم', 'تصميم'):
                raise ValueError(
                    'لا يمكن إرسال الموديل لورشة المكن وهو لا يزال في مرحلة التصميم؛ يجب صرف القماش والقص أولاً.'
                )
            part_cut = 0
            if piece_type in ('shirt', 'pants', 'jacket'):
                part_cut = int(getattr(model, f'cut_{piece_type}_pieces', 0) or 0)
            if part_cut <= 0:
                part_cut = int(model.total_cut_pieces or 0)
            if part_cut <= 0:
                raise ValueError('لا يمكن إرسال الموديل لورشة المكن قبل تسجيل كميات القص الفعلية.')
            from django.db.models import Sum as _Sum
            already_sent = int(
                SewingDispatch.objects.filter(model=model, piece_type=piece_type)
                .aggregate(total=_Sum('pieces_count'))['total'] or 0
            )
            remaining_allowed = max(0, part_cut - already_sent)
            if already_sent + int(pieces_count) > part_cut:
                if not allow_over_limit:
                    raise ValueError(
                        f'إجمالي القطع المرسلة للمكن ({already_sent + int(pieces_count)}) يتجاوز الكمية المقصوصة ({part_cut})؛ '
                        f'المتاح للإرسال حالياً: {remaining_allowed} قطعة.'
                    )
                over_limit_meta = {
                    'part_cut': part_cut,
                    'already_sent': already_sent,
                    'remaining_allowed': remaining_allowed,
                    'requested_pieces': int(pieces_count),
                    'new_total_sent': already_sent + int(pieces_count),
                    'over_by': (already_sent + int(pieces_count)) - part_cut,
                }
            if piece_type == 'shirt':
                model.sewing_shirt_workshop = workshop_name
                model.sewing_shirt_expected_date = expected_delivery_date
                model.sewing_shirt_status = 'في ورشة المكن'
                model.sewing_shirt_pieces = pieces_count
            elif piece_type == 'pants':
                model.sewing_pants_workshop = workshop_name
                model.sewing_pants_expected_date = expected_delivery_date
                model.sewing_pants_status = 'في ورشة المكن'
                model.sewing_pants_pieces = pieces_count

            model.sewing_workshop = workshop_name
            model.sewing_expected_date = expected_delivery_date
            model.sewing_pieces_count = pieces_count
            # Only this part moves to sewing; the coarse status follows the slowest part.
            advance_parts_to_stage(model, 'sewing', [piece_type])
            derive_pipeline_status(model)
            model._skip_timeline_signal = True
            model.save()

        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        clean_notes = (notes or '').strip()
        # اربط الورشة المسجلة بالاسم إن لم تُمرَّر صريحاً، مع الإبقاء على الاسم النصي كما هو.
        if workshop is None and workshop_name:
            workshop = Workshop.objects.filter(name__iexact=workshop_name).first()
        dispatch = SewingDispatch.objects.create(
            client_id=client_id,
            model=model,
            piece_type=(piece_type or 'shirt')[:100],
            piece_label=(resolved_label or '')[:100],
            routing_group=routing_group,
            routing_piece=routing_piece,
            workshop_name=workshop_name,
            workshop=workshop,
            pieces_count=pieces_count,
            expected_delivery_date=expected_delivery_date,
            dispatched_at_str=now_str,
            status='في ورشة المكن',
            notes=clean_notes,
            cost_per_piece=unit_cost,
            total_cost=total_work_cost,
        )

        if is_custom:
            from .services_routing import sync_custom_model_status
            sync_custom_model_status(model, save=False)
            model._skip_timeline_signal = True
            model.save()

        tl_notes = f"تم إرسال {pieces_count} قطعة [{resolved_label}] للخياطة إلى ورشة ({workshop_name})، تاريخ الاستلام المتوقع: {expected_delivery_date}"
        if over_limit_meta:
            tl_notes += (
                f" | تجاوز العدد المقصوص (+{over_limit_meta['over_by']} قطعة عن المقصوص {over_limit_meta['part_cut']} بتأكيد المستخدم)"
            )
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم المكن والخياطة',
            title=f'إرسال [{resolved_label}] إلى ورشة المكن: {workshop_name}',
            user=user_name,
            timestamp_str=now_str,
            notes=tl_notes,
            details={
                'phase_type': 'sewing_dispatch',
                'record_id': dispatch.client_id or str(dispatch.id),
                'piece_type': dispatch.piece_type,
                'piece_label': resolved_label,
                'routing_group_id': dispatch.routing_group_id,
                'routing_piece_id': dispatch.routing_piece_id,
                'workshop_name': workshop_name,
                'pieces_count': pieces_count,
                'expected_delivery_date': str(expected_delivery_date),
                'dispatched_at': now_str,
                'status': 'في ورشة المكن',
                'worker_notes': clean_notes,
                'operator_name': user_name,
                'cost_per_piece': unit_cost,
                'total_cost': total_work_cost,
                **({'allow_over_limit': True, 'over_limit': over_limit_meta} if over_limit_meta else {}),
            }
        )

    dispatch._over_limit_meta = over_limit_meta
    return dispatch


def receive_model_from_sewing_service(
    dispatch_id,
    user_name='مراقب الجودة',
    notes='',
    received_qty=None,
    quick_receive=False,
):
    """
    Receives model from sewing workshop and routes it to QC (العد بعد المكن) once complete.

    - When ``quick_receive=True``: records receipt date/timestamp immediately without
      requiring piece count entry at receipt time (marks the dispatch received and moves
      the part to ``qc_after_sewing`` so counting & workshop evaluation happen in QC).
    - Otherwise supports partial receipt on several batches: requires an explicit
      positive ``received_qty`` (0 < received_qty <= remaining), recalculates
      ``total_cost = round(received_pieces * cost_per_piece, 2)``, and keeps the
      part in ``sewing`` until ``received_pieces >= pieces_count``.
    """
    target = resolve_by_id(SewingDispatch, dispatch_id)
    if not target:
        raise ValueError("إرسالية الخياطة غير موجودة")
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    clean_notes = (notes or '').strip()

    with transaction.atomic():
        dispatch = SewingDispatch.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=dispatch.model_id)

        total_pieces = int(dispatch.pieces_count or 0)
        already_received = int(dispatch.received_pieces or 0)
        remaining_before = max(0, total_pieces - already_received)

        if quick_receive:
            if dispatch.status == 'تم الاستلام' and remaining_before <= 0:
                raise ValueError('تم استلام هذه التشغيلة مسبقاً')
            batch_qty = remaining_before
        else:
            if remaining_before <= 0:
                raise ValueError('تم استلام كامل كمية هذه التشغيلة مسبقاً')

            if received_qty in (None, ''):
                raise ValueError('يجب تحديد عدد القطع المستلمة صراحةً (أكبر من صفر)')
            try:
                requested_qty = int(received_qty)
            except (TypeError, ValueError):
                raise ValueError('عدد القطع المستلمة يجب أن يكون رقماً صحيحاً موجباً')

            if requested_qty <= 0:
                raise ValueError('عدد القطع المستلمة يجب أن يكون أكبر من صفر')
            if requested_qty > remaining_before:
                raise ValueError(
                    f'لا يمكن استلام ({requested_qty}) قطعة — المتبقي بالورشة ({remaining_before}) قطعة فقط'
                )

            batch_qty = requested_qty

        dispatch.received_pieces = already_received + batch_qty
        dispatch.total_cost = (
            Decimal(str(dispatch.cost_per_piece or 0)) * Decimal(int(dispatch.received_pieces or 0))
        ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        history = list(dispatch.receive_history) if isinstance(dispatch.receive_history, list) else []
        history_entry = {
            'date': now_str,
            'qty': batch_qty,
            'total_received': dispatch.received_pieces,
            'user': user_name,
            'notes': clean_notes,
        }
        if quick_receive:
            history_entry['quick_receive'] = True
        history.append(history_entry)
        dispatch.receive_history = history
        is_complete = quick_receive or (dispatch.received_pieces >= total_pieces)
        dispatch.status = 'تم الاستلام' if is_complete else 'استلام جزئي'
        dispatch.received_date = date.today()
        dispatch.received_at_str = now_str
        if clean_notes:
            dispatch.notes = _append_receive_note(dispatch.notes, clean_notes)
        dispatch.save()

        if is_complete:
            is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
            if is_custom and (dispatch.routing_group_id or dispatch.routing_piece_id):
                from .services_routing import (
                    advance_routing_group_stage,
                    advance_routing_piece,
                    sync_custom_model_status,
                )
                if dispatch.routing_group_id:
                    other_pending_same_group = SewingDispatch.objects.filter(
                        model=model,
                        routing_group_id=dispatch.routing_group_id,
                    ).exclude(id=dispatch.id).exclude(status='تم الاستلام').exists()
                    if not other_pending_same_group:
                        advance_routing_group_stage(model, dispatch.routing_group_id, 'sewing')
                        sync_custom_model_status(model, save=False)
                elif dispatch.routing_piece_id:
                    other_pending_same_piece = SewingDispatch.objects.filter(
                        model=model,
                        routing_piece_id=dispatch.routing_piece_id,
                        routing_group__isnull=True,
                    ).exclude(id=dispatch.id).exclude(status='تم الاستلام').exists()
                    if not other_pending_same_piece:
                        advance_routing_piece(dispatch.routing_piece_id, 'sewing')
                        sync_custom_model_status(model, save=False)
            else:
                other_pending_same_part = SewingDispatch.objects.filter(
                    model=model,
                    piece_type=dispatch.piece_type or 'shirt',
                ).exclude(id=dispatch.id).exclude(status='تم الاستلام').exists()
                if not other_pending_same_part:
                    if dispatch.piece_type == 'shirt':
                        model.sewing_shirt_status = 'تم الاستلام'
                    elif dispatch.piece_type == 'pants':
                        model.sewing_pants_status = 'تم الاستلام'
                    # لا نُرقّي القطعة إلى «العد بعد المكن» إلا عند اكتمال استلام كل إرساليات هذه القطعة.
                    advance_parts_to_stage(model, 'qc_after_sewing', [dispatch.piece_type or 'shirt'])
                    derive_pipeline_status(model)

        other_pending = SewingDispatch.objects.filter(model=model).exclude(id=dispatch.id).exclude(status='تم الاستلام').exists()
        all_done = not other_pending and is_complete

        model._skip_timeline_signal = True
        model.save()

        label = dispatch.piece_label or PART_LABELS.get(dispatch.piece_type, 'قطعة')
        if quick_receive:
            tl_notes = (
                f"تم تسجيل استلام [{label}] من ورشة {dispatch.workshop_name} بتاريخ {now_str} "
                f"(بانتظار العد الفعلي وتقييم الورشة في الفرز بعد المكن)"
            )
        else:
            tl_notes = (
                f"استلام دفعة ({batch_qty} قطعة) — إجمالي المستلم {dispatch.received_pieces} من {total_pieces} [{label}] "
                f"من ورشة {dispatch.workshop_name}"
                f"{' واكتمال القطع وتوجيه الموديل تلقائياً إلى الفرز والجودة (العد بعد المكن)' if all_done else ''}"
            )
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم المكن والفرز',
            title=f'استلام [{label}] من ورشة المكن',
            user=user_name,
            timestamp_str=now_str,
            notes=tl_notes,
            details={
                'phase_type': 'sewing_receive',
                'record_id': dispatch.client_id or str(dispatch.id),
                'piece_type': dispatch.piece_type,
                'piece_label': label,
                'workshop_name': dispatch.workshop_name,
                'pieces_count': dispatch.pieces_count,
                'batch_qty': batch_qty,
                'received_pieces': dispatch.received_pieces,
                'remaining_pieces': max(0, total_pieces - dispatch.received_pieces),
                'dispatched_at': dispatch.dispatched_at_str or '',
                'expected_delivery_date': str(dispatch.expected_delivery_date or ''),
                'received_at': now_str,
                'status': dispatch.status,
                'cost_per_piece': float(dispatch.cost_per_piece or 0),
                'total_cost': float(dispatch.total_cost or 0),
                'worker_notes': clean_notes,
                'operator_name': user_name,
            }
        )

    return dispatch


# ---------------------------------------------------------------------------
# Assembly & Packaging services (الأسمبلي والأمبالاج)
# ---------------------------------------------------------------------------

def _parse_date_value(value):
    """Parses a date-ish value safely (returns None for empty / invalid input)."""
    if value in (None, ''):
        return None
    if isinstance(value, date):
        return value
    return parse_date(str(value)[:10])


def get_or_create_packaging_requirement(model):
    """Returns the PackagingRequirement of a model, creating it lazily."""
    if not model:
        raise ValueError('الموديل غير موجود')
    requirement, _created = PackagingRequirement.objects.get_or_create(model=model)
    return requirement


def get_or_create_secondary_requirement(model):
    """يرجع سجل المتطلبات الثانوية للموديل، وينشئه تلقائياً مع ترحيل بيانات PackagingRequirement إن وُجدت."""
    if not model:
        raise ValueError('الموديل غير موجود')
    sec_req = ModelSecondaryRequirement.objects.filter(model=model).first()
    if sec_req is not None:
        return sec_req

    legacy = PackagingRequirement.objects.filter(model=model).first()
    defaults = {}
    if legacy is not None:
        photo_status = (
            'received'
            if legacy.received_from_photo_date
            else ('in_progress' if (legacy.sent_to_photo_date or int(legacy.photography_sent_qty or 0) > 0) else 'not_started')
        )
        cards_status = (
            'received'
            if legacy.received_printed_cards_date
            else ('in_progress' if legacy.sent_to_print_cards_date else 'not_started')
        )
        defaults = {
            'photo_status': photo_status,
            'photo_sent_qty': int(legacy.photography_sent_qty or 0),
            'photo_sent_date': legacy.sent_to_photo_date,
            'photo_received_date': legacy.received_from_photo_date,
            'photo_received_qty': int(legacy.photography_received_qty or 0),
            'photo_notes': legacy.notes or '',
            'cards_status': cards_status,
            'cards_ordered_date': legacy.sent_to_print_cards_date,
            'cards_received_date': legacy.received_printed_cards_date,
        }
    sec_req, _created = ModelSecondaryRequirement.objects.get_or_create(model=model, defaults=defaults)
    return sec_req


def sync_packaging_requirement_from_secondary(sec_req):
    """يزامن PackagingRequirement تلقائياً من ModelSecondaryRequirement للحفاظ على توافق جاهزية الموديلات والدَست."""
    if not sec_req or not sec_req.model_id:
        return None
    pkg_req, _created = PackagingRequirement.objects.get_or_create(model=sec_req.model)
    today = date.today()

    # 1. التصوير
    if sec_req.photo_status == 'received':
        pkg_req.sent_to_photo_date = sec_req.photo_sent_date or pkg_req.sent_to_photo_date or today
        pkg_req.received_from_photo_date = sec_req.photo_received_date or pkg_req.received_from_photo_date or today
    elif sec_req.photo_status == 'in_progress':
        pkg_req.sent_to_photo_date = sec_req.photo_sent_date or pkg_req.sent_to_photo_date or today
        pkg_req.received_from_photo_date = sec_req.photo_received_date
    else:
        pkg_req.sent_to_photo_date = sec_req.photo_sent_date
        pkg_req.received_from_photo_date = sec_req.photo_received_date

    sent_qty = max(0, int(sec_req.photo_sent_qty or 0))
    recv_qty = max(0, int(sec_req.photo_received_qty or 0))
    if sent_qty > 0 and recv_qty > sent_qty:
        recv_qty = sent_qty
    pkg_req.photography_sent_qty = sent_qty
    pkg_req.photography_received_qty = recv_qty

    # 2. الكروت (تُزامن مباشرةً من cards_status وتواريخ الكروت دون الاعتماد على ورق التصوير)
    sent_print_date = sec_req.cards_ordered_date
    recv_print_date = sec_req.cards_received_date

    if sec_req.cards_status == 'received':
        pkg_req.sent_to_print_cards_date = sent_print_date or pkg_req.sent_to_print_cards_date or today
        pkg_req.received_printed_cards_date = recv_print_date or pkg_req.received_printed_cards_date or today
    elif sec_req.cards_status == 'in_progress':
        pkg_req.sent_to_print_cards_date = sent_print_date or pkg_req.sent_to_print_cards_date or today
        pkg_req.received_printed_cards_date = recv_print_date
    else:
        pkg_req.sent_to_print_cards_date = sent_print_date
        pkg_req.received_printed_cards_date = recv_print_date

    pkg_req.notes = sec_req.photo_notes or sec_req.cards_notes or pkg_req.notes or ''
    pkg_req.save()
    return pkg_req


def packaging_requirement_summary(model):
    """Readiness summary used by the UI to gate the dest stage."""
    requirement = PackagingRequirement.objects.filter(model=model).first()
    if not requirement:
        return {
            'exists': False,
            'id': '',
            'is_complete': False,
            'missing_steps': [PACKAGING_STEP_LABELS[key] for key in PACKAGING_STEP_ORDER],
        }
    return {
        'exists': True,
        'id': requirement.client_id or str(requirement.id),
        'is_complete': requirement.is_complete,
        'missing_steps': requirement.missing_steps,
    }


def set_packaging_step_service(model, step, step_date=None, notes=None,
                               user_name='مسؤول الأمبالاج', sent_qty=None,
                               received_qty=None):
    """Sets one of the four packaging requirement dates and logs a timeline entry.

    Additionally tracks the photography sample quantities:
      * sent_to_photo     → photography_sent_qty (temporarily deducted from production)
      * received_from_photo → photography_received_qty (returned when the photographer is done)
    """
    if step not in PACKAGING_STEP_ORDER:
        raise ValueError('خطوة متطلبات الأمبالاج غير معروفة')
    requirement = get_or_create_packaging_requirement(model)

    parsed_date = _parse_date_value(step_date) or date.today()
    setattr(requirement, f'{step}_date', parsed_date)

    def _as_int(value):
        try:
            return max(0, int(float(value)))
        except (TypeError, ValueError):
            return None

    clean_sent_qty = _as_int(sent_qty)
    clean_received_qty = _as_int(received_qty)
    if step == 'sent_to_photo' and clean_sent_qty is not None:
        requirement.photography_sent_qty = clean_sent_qty
    if step == 'received_from_photo' and clean_received_qty is not None:
        requirement.photography_received_qty = clean_received_qty
    # Guard: never report receiving more than was actually sent.
    if requirement.photography_received_qty > requirement.photography_sent_qty:
        requirement.photography_received_qty = requirement.photography_sent_qty

    clean_notes = (notes or '').strip()
    if clean_notes:
        requirement.notes = clean_notes
    requirement.save()

    step_label = PACKAGING_STEP_LABELS[step]
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    tl_notes = f"تم تسجيل ({step_label}) بتاريخ {parsed_date.isoformat()}"
    if step == 'sent_to_photo' and requirement.photography_sent_qty:
        tl_notes += f" - أُرسل للتصوير {requirement.photography_sent_qty} قطعة (خصم مؤقت من الإنتاج)"
    if step == 'received_from_photo':
        tl_notes += (
            f" - استُلم من التصوير {requirement.photography_received_qty} قطعة"
            f" (المتبقي بالتصوير: {requirement.photography_outstanding_qty})"
        )
    if requirement.is_complete:
        tl_notes += " - اكتملت متطلبات الأمبالاج وأصبح الموديل جاهزاً لمرحلة الدَست"
    elif clean_notes:
        tl_notes += f" | ملاحظات: {clean_notes}"

    ModelTimeline.objects.create(
        model=model,
        stage='الأسمبلي والأمبالاج',
        title=f"متطلبات الأمبالاج: {step_label}",
        notes=tl_notes,
        user=user_name,
        timestamp_str=now_str,
        details={
            'phase_type': 'packaging_requirement_step',
            'record_id': requirement.client_id or str(requirement.id),
            'step': step,
            'step_label': step_label,
            'step_date': parsed_date.isoformat(),
            'photography_sent_qty': requirement.photography_sent_qty,
            'photography_received_qty': requirement.photography_received_qty,
            'photography_outstanding_qty': requirement.photography_outstanding_qty,
            'missing_steps': requirement.missing_steps,
            'is_complete': requirement.is_complete,
            'worker_notes': clean_notes,
            'operator_name': user_name,
        },
    )
    return requirement


def _model_part_pieces(model, part):
    """أفضل عدد قطع متاح لهذه القطعة في الموديل (لحساب تكاليف التشطيب/المكواة).

    يعتمد على العد السليم (qc_*) أولاً، ثم المقصوص (cut_*)، ثم العد بعد المكن،
    وأخيراً إجمالي المقصوص — بنفس أولويات تقارير الإنتاج.
    """
    key = normalize_part_key(part)
    if key in ('shirt', 'pants', 'jacket'):
        value = int(getattr(model, f'qc_{key}_pieces', 0) or 0)
        if value:
            return value
        value = int(getattr(model, f'cut_{key}_pieces', 0) or 0)
        if value:
            return value
    return (
        int(getattr(model, 'count_after_sewing', 0) or 0)
        or int(getattr(model, 'total_cut_pieces', 0) or 0)
        or int(getattr(model, 'target_cut_quantity', 0) or 0)
        or 0
    )


def start_finishing_service(model, parts=None, entry_date=None, expected_exit_date=None,
                            notes=None, vendor_name=None, user_name='مسؤول التشطيب',
                            cost_per_piece=0.0, total_cost=None, workshop=None,
                            pieces_count=None, routing_group_id=None, routing_piece_id=None,
                            piece_label=None, daily_log_reminder_enabled=None):
    """
    Starts (or updates) the finishing stage for the given model parts or dynamic routing unit.
    Each part/unit gets its own FinishingRecord and its own ``part_stages`` entry;
    the other parts are never touched by another part's progress.
    """
    if not model:
        raise ValueError('الموديل غير موجود')

    clean_notes = (notes or '').strip()
    clean_vendor = (vendor_name or '').strip()
    clean_piece_label = (piece_label or '').strip()[:100]
    entry = _parse_date_value(entry_date) or date.today()
    expected = _parse_date_value(expected_exit_date)
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    unit_cost, total_finish_cost = resolve_cost_values(cost_per_piece, total_cost)

    explicit_pieces = None
    if pieces_count not in (None, ''):
        if isinstance(pieces_count, bool):
            raise ValueError('عدد القطع المسلمة للتشطيب غير صالح')
        try:
            explicit_pieces = int(float(pieces_count))
        except (TypeError, ValueError):
            raise ValueError('عدد القطع المسلمة للتشطيب يجب أن يكون رقماً صحيحاً غير سالب')
        if explicit_pieces < 0:
            raise ValueError('عدد القطع المسلمة للتشطيب لا يمكن أن يكون سالباً')

    reminder_explicit = daily_log_reminder_enabled is not None
    reminder_val = True if daily_log_reminder_enabled is None else bool(daily_log_reminder_enabled)

    # اربط الورشة المسجلة بالاسم إن لم تُمرَّر صريحاً، مع الإبقاء على الاسم النصي كما هو.
    if workshop is None and clean_vendor:
        workshop = Workshop.objects.filter(name__iexact=clean_vendor).first()

    with transaction.atomic():
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        ensure_part_stages(model)

        is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
        routing_group = None
        routing_piece = None
        if routing_group_id not in (None, ''):
            from .models_production import ModelRoutingGroup
            try:
                rg_pk = int(routing_group_id)
            except (TypeError, ValueError):
                raise ValueError('معرف مجموعة خط السير غير صالح')
            routing_group = ModelRoutingGroup.objects.filter(pk=rg_pk, model_item=model).first()
            if not routing_group:
                raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
        elif routing_piece_id not in (None, ''):
            from .models_production import ModelRoutingPiece
            try:
                rp_pk = int(routing_piece_id)
            except (TypeError, ValueError):
                raise ValueError('معرف قطعة خط السير غير صالح')
            routing_piece = ModelRoutingPiece.objects.filter(pk=rp_pk, model_item=model).first()
            if not routing_piece:
                raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')

        # Build target specs: list of dicts {part_key, piece_label, routing_group, routing_piece, default_pieces, legacy_stage_key}
        targets = []
        if routing_group is not None:
            from .services_routing import get_routing_group_expected_quantity
            grp_expected = 0
            try:
                grp_expected = int(get_routing_group_expected_quantity(routing_group, 'finishing') or 0)
            except Exception:
                grp_expected = 0
            fallback_key = normalize_part_key(routing_group.garment_type or routing_group.name)
            default_pcs = grp_expected or _model_part_pieces(model, fallback_key)
            targets.append({
                'part_key': f'grp-{routing_group.pk}',
                'piece_label': clean_piece_label or (routing_group.name or '').strip()[:100] or f'grp-{routing_group.pk}',
                'routing_group': routing_group,
                'routing_piece': None,
                'default_pieces': default_pcs,
                'legacy_stage_key': fallback_key,
            })
        elif routing_piece is not None:
            from .services_routing import get_routing_piece_expected_quantity
            pc_expected = 0
            try:
                pc_expected = int(
                    get_routing_piece_expected_quantity(
                        routing_piece, int(routing_piece.current_step_index or 1)
                    ) or 0
                )
            except Exception:
                pc_expected = 0
            fallback_key = normalize_part_key(routing_piece.name)
            default_pcs = pc_expected or _model_part_pieces(model, fallback_key)
            targets.append({
                'part_key': f'pc-{routing_piece.pk}',
                'piece_label': clean_piece_label or (routing_piece.name or '').strip()[:100] or f'pc-{routing_piece.pk}',
                'routing_group': None,
                'routing_piece': routing_piece,
                'default_pieces': default_pcs,
                'legacy_stage_key': fallback_key,
            })
        else:
            requested = [normalize_part_key(part) for part in (parts or get_model_parts(model))]
            part_keys = []
            for part in requested:
                if part in ('shirt', 'pants', 'jacket', 'single') and part not in part_keys:
                    part_keys.append(part)
            if not part_keys:
                part_keys = ['shirt']
            for part in part_keys:
                lbl = (
                    clean_piece_label
                    if (clean_piece_label and len(part_keys) == 1)
                    else PART_LABELS.get(part, part)
                )
                targets.append({
                    'part_key': part,
                    'piece_label': lbl[:100],
                    'routing_group': None,
                    'routing_piece': None,
                    'default_pieces': _model_part_pieces(model, part),
                    'legacy_stage_key': part,
                })

        # Never pull a part back: parts that already left finishing keep their stage.
        if is_custom:
            from .models_production import ModelRoutingPiece
            from .services_routing import get_piece_current_step
            custom_pieces = list(ModelRoutingPiece.objects.filter(model_item=model).prefetch_related('steps'))
            has_finishing_ready = any(
                (st := get_piece_current_step(p)) is not None
                and st.stage_key in ('qc_after_sewing', 'finishing')
                for p in custom_pieces
            )
            if not has_finishing_ready:
                raise ValueError('لا توجد قطع وصلت إلى مرحلة التشطيب في خط سير الموديل حالياً.')
        else:
            current_stages = get_part_stages(model)
            not_ready_for_finishing = [
                t['legacy_stage_key'] for t in targets
                if t['legacy_stage_key'] in current_stages
                and _stage_index(current_stages.get(t['legacy_stage_key'], 'cutting')) < _stage_index('qc_after_sewing')
            ]
            if not_ready_for_finishing:
                labels = ' / '.join(PART_LABELS.get(part, part) for part in not_ready_for_finishing)
                raise ValueError(
                    f"لا يمكن بدء التشطيب قبل وصول القطع ({labels}) إلى مرحلة ما بعد المكن"
                )
            targets = [
                t for t in targets
                if t['legacy_stage_key'] not in current_stages
                or _stage_index(current_stages.get(t['legacy_stage_key'], 'cutting')) <= _stage_index('finishing')
            ]
            if not targets:
                raise ValueError('القطع المحددة تجاوزت مرحلة التشطيب بالفعل')

        records = []
        part_totals = []
        part_keys_out = []
        stages = get_part_stages(model)
        # عند إدخال إجمالي ثابت بدون سعر قطعة لعدة أجزاء، نوزّعه على الأجزاء بالتساوي بدلاً من تكراره.
        split_explicit_total = (
            round(float(total_finish_cost) / len(targets), 2)
            if (unit_cost == 0 and total_finish_cost > 0 and len(targets) > 1)
            else total_cost
        )
        for target in targets:
            part = target['part_key']
            part_keys_out.append(part)
            resolved_pieces = (
                explicit_pieces if explicit_pieces is not None else int(target['default_pieces'] or 0)
            )
            part_unit_cost, part_total_cost = resolve_cost_values(
                cost_per_piece, split_explicit_total, pieces_count=resolved_pieces
            )
            part_totals.append(part_total_cost)
            record, created = FinishingRecord.objects.get_or_create(
                model=model,
                part_type=part,
                defaults={
                    'piece_label': target['piece_label'],
                    'routing_group': target['routing_group'],
                    'routing_piece': target['routing_piece'],
                    'pieces_count': resolved_pieces,
                    'daily_log_reminder_enabled': reminder_val,
                    'entry_date': entry,
                    'expected_exit_date': expected,
                    'vendor_name': clean_vendor,
                    'workshop': workshop,
                    'notes': clean_notes or None,
                    'cost_per_piece': part_unit_cost,
                    'total_cost': part_total_cost,
                },
            )
            if not created:
                record.entry_date = record.entry_date or entry
                if expected:
                    record.expected_exit_date = expected
                if clean_notes:
                    record.notes = clean_notes
                if clean_vendor:
                    record.vendor_name = clean_vendor
                if workshop is not None:
                    record.workshop = workshop
                if target['routing_group'] is not None:
                    record.routing_group = target['routing_group']
                if target['routing_piece'] is not None:
                    record.routing_piece = target['routing_piece']
                if clean_piece_label:
                    record.piece_label = target['piece_label']
                if explicit_pieces is not None:
                    record.pieces_count = explicit_pieces
                elif not int(record.pieces_count or 0) and resolved_pieces > 0:
                    record.pieces_count = resolved_pieces
                if reminder_explicit:
                    record.daily_log_reminder_enabled = reminder_val
                if part_unit_cost or part_total_cost:
                    record.cost_per_piece = part_unit_cost
                    record.total_cost = part_total_cost
                record.save()
            # Only the requested parts move into finishing; siblings keep their stage.
            legacy_k = target['legacy_stage_key']
            if legacy_k in stages or legacy_k in ('shirt', 'pants', 'jacket', 'single'):
                stages[legacy_k] = 'finishing'
            records.append(record)

        # دائماً نحسب الإجمالي من مجموع تكلفة قطع كل الأجزاء على الباك إند (ولا يُصفّر بصفر من الواجهة).
        if total_cost in (None, '', 0, '0', 0.0) or unit_cost > 0:
            total_finish_cost = round(sum(part_totals), 2)

        model.part_stages = stages
        model._skip_timeline_signal = True
        model.save()
        if is_custom:
            from .services_routing import sync_custom_model_status
            sync_custom_model_status(model, save=True)
        else:
            sync_model_status_from_part_stages(model)

        labels = ' / '.join(record.piece_label or record.part_type for record in records)
        tl_notes = f"تم تسجيل دخول [{labels}] إلى قسم التشطيب بتاريخ {entry.isoformat()}"
        if clean_vendor:
            tl_notes += f" | الجهة: {clean_vendor}"
        if expected:
            tl_notes += f" - الخروج المتوقع: {expected.isoformat()}"
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم التشطيب',
            title=f'دخول التشطيب: {labels}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'finishing_start',
                'record_ids': [record.client_id or str(record.id) for record in records],
                'parts': part_keys_out,
                'pieces_count': sum(int(r.pieces_count or 0) for r in records) if len(records) == 1 else None,
                'entry_date': entry.isoformat(),
                'expected_exit_date': expected.isoformat() if expected else '',
                'vendor_name': clean_vendor,
                'worker_notes': clean_notes,
                'operator_name': user_name,
                'cost_per_piece': unit_cost,
                'total_cost': total_finish_cost,
            },
        )
    return records


def receive_finishing_service(record_id, actual_exit_date=None, notes=None,
                              user_name='مسؤول التشطيب', defects_matrix=None):
    """
    Receives one garment part from finishing. When all parts of the model are
    received the model is promoted to «في المكواة».
    """
    target = resolve_by_id(FinishingRecord, record_id)
    if not target:
        raise ValueError('سجل التشطيب غير موجود')

    actual = _parse_date_value(actual_exit_date) or date.today()
    clean_notes = (notes or '').strip()
    with transaction.atomic():
        record = FinishingRecord.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
        if record.actual_exit_date is not None:
            if defects_matrix is not None:
                record.defects_matrix = defects_matrix
                record.save()
            return record
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=record.model_id)
        record.actual_exit_date = actual
        if clean_notes:
            record.notes = _append_receive_note(record.notes, clean_notes)
        if defects_matrix is not None:
            record.defects_matrix = defects_matrix
        record.save()

        # Move only this part to ironing; the model status follows the least advanced part.
        ensure_part_stages(model)
        all_received = not FinishingRecord.objects.filter(
            model=model, actual_exit_date__isnull=True
        ).exists()
        if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
            from .services_routing import (
                advance_custom_model_pieces_at_stage,
                advance_routing_group_stage,
                advance_routing_piece,
                sync_custom_model_status,
            )
            if record.routing_group_id:
                advance_routing_group_stage(model, record.routing_group_id, 'finishing')
            elif record.routing_piece_id:
                advance_routing_piece(record.routing_piece_id, 'finishing')
            else:
                advance_custom_model_pieces_at_stage(model, 'finishing', part_type=record.part_type)
            if all_received:
                advance_custom_model_pieces_at_stage(model, 'finishing')
            sync_custom_model_status(model, save=True)
        else:
            sync_model_status_from_part_stages(model)

        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        label = record.piece_label or PART_LABELS.get(record.part_type, 'قطعة')
        tl_notes = f"تم استلام [{label}] من التشطيب بتاريخ {actual.isoformat()}"
        if all_received:
            tl_notes += ' - اكتملت كل قطع التشطيب وتوجيه الموديل تلقائياً إلى قسم المكواة'
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم التشطيب',
            title=f'استلام [{label}] من التشطيب',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'finishing_receive',
                'record_id': record.client_id or str(record.id),
                'part_type': record.part_type,
                'piece_label': label,
                'entry_date': record.entry_date.isoformat() if record.entry_date else '',
                'expected_exit_date': record.expected_exit_date.isoformat() if record.expected_exit_date else '',
                'actual_exit_date': actual.isoformat(),
                'all_parts_received': all_received,
                'worker_notes': clean_notes,
                'operator_name': user_name,
            },
        )
    return record


ASSEMBLY_STAGE_STATUS = {
    'ironing': 'في المكواة',
    'packaging': 'في التعبئة والتغليف',
    'dest': 'جاهز للدَست',
}

ASSEMBLY_STAGE_NEXT_STATUS = {
    'ironing': 'في التعبئة والتغليف',
    'packaging': 'جاهز للدَست',
    'dest': 'مخزن الإنتاج التام',
}


def start_ironing_service(model, part_type=None, parts=None, entry_date=None,
                          expected_exit_date=None, notes=None, vendor_name=None,
                          user_name='مسؤول المكواة', cost_per_piece=0.0, total_cost=None,
                          workshop=None, pieces_count=None, routing_group_id=None,
                          routing_piece_id=None, piece_label=None,
                          daily_log_reminder_enabled=None):
    """Starts (or updates) the ironing stage for one or more garment parts or dynamic routing unit.

    Ironing is tracked per part / routing unit: each unit gets its own AssemblyStageRecord with
    ``stage='ironing'`` and never alters sibling parts.
    """
    if not model:
        raise ValueError('الموديل غير موجود')

    clean_notes = (notes or '').strip()
    clean_vendor = (vendor_name or '').strip()
    clean_piece_label = (piece_label or '').strip()[:100]
    entry = _parse_date_value(entry_date) or date.today()
    expected = _parse_date_value(expected_exit_date)
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
    unit_cost, total_iron_cost = resolve_cost_values(cost_per_piece, total_cost)

    explicit_pieces = None
    if pieces_count not in (None, ''):
        if isinstance(pieces_count, bool):
            raise ValueError('عدد القطع المسلمة للمكواة غير صالح')
        try:
            explicit_pieces = int(float(pieces_count))
        except (TypeError, ValueError):
            raise ValueError('عدد القطع المسلمة للمكواة يجب أن يكون رقماً صحيحاً غير سالب')
        if explicit_pieces < 0:
            raise ValueError('عدد القطع المسلمة للمكواة لا يمكن أن يكون سالباً')

    reminder_explicit = daily_log_reminder_enabled is not None
    reminder_val = True if daily_log_reminder_enabled is None else bool(daily_log_reminder_enabled)

    # اربط الورشة المسجلة بالاسم إن لم تُمرَّر صريحاً، مع الإبقاء على الاسم النصي كما هو.
    if workshop is None and clean_vendor:
        workshop = Workshop.objects.filter(name__iexact=clean_vendor).first()

    with transaction.atomic():
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        ensure_part_stages(model)
        stages = get_part_stages(model)

        is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
        routing_group = None
        routing_piece = None
        if routing_group_id not in (None, ''):
            from .models_production import ModelRoutingGroup
            try:
                rg_pk = int(routing_group_id)
            except (TypeError, ValueError):
                raise ValueError('معرف مجموعة خط السير غير صالح')
            routing_group = ModelRoutingGroup.objects.filter(pk=rg_pk, model_item=model).first()
            if not routing_group:
                raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
        elif routing_piece_id not in (None, ''):
            from .models_production import ModelRoutingPiece
            try:
                rp_pk = int(routing_piece_id)
            except (TypeError, ValueError):
                raise ValueError('معرف قطعة خط السير غير صالح')
            routing_piece = ModelRoutingPiece.objects.filter(pk=rp_pk, model_item=model).first()
            if not routing_piece:
                raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')

        targets = []
        if routing_group is not None:
            from .services_routing import get_routing_group_expected_quantity
            try:
                grp_expected = int(get_routing_group_expected_quantity(routing_group, 'ironing') or 0)
            except Exception:
                grp_expected = 0
            fallback_key = normalize_part_key(routing_group.garment_type or routing_group.name)
            fin_rec = FinishingRecord.objects.filter(
                model=model, routing_group=routing_group
            ).only('pieces_count').first()
            default_pcs = (
                int(fin_rec.pieces_count or 0) if fin_rec and int(fin_rec.pieces_count or 0) > 0
                else (grp_expected or _model_part_pieces(model, fallback_key))
            )
            targets.append({
                'part_key': f'grp-{routing_group.pk}',
                'piece_label': clean_piece_label or (routing_group.name or '').strip()[:100] or f'grp-{routing_group.pk}',
                'routing_group': routing_group,
                'routing_piece': None,
                'default_pieces': default_pcs,
                'legacy_stage_key': fallback_key,
            })
        elif routing_piece is not None:
            from .services_routing import get_routing_piece_expected_quantity
            try:
                pc_expected = int(
                    get_routing_piece_expected_quantity(
                        routing_piece, int(routing_piece.current_step_index or 1)
                    ) or 0
                )
            except Exception:
                pc_expected = 0
            fallback_key = normalize_part_key(routing_piece.name)
            fin_rec = FinishingRecord.objects.filter(
                model=model, routing_piece=routing_piece
            ).only('pieces_count').first()
            default_pcs = (
                int(fin_rec.pieces_count or 0) if fin_rec and int(fin_rec.pieces_count or 0) > 0
                else (pc_expected or _model_part_pieces(model, fallback_key))
            )
            targets.append({
                'part_key': f'pc-{routing_piece.pk}',
                'piece_label': clean_piece_label or (routing_piece.name or '').strip()[:100] or f'pc-{routing_piece.pk}',
                'routing_group': None,
                'routing_piece': routing_piece,
                'default_pieces': default_pcs,
                'legacy_stage_key': fallback_key,
            })
        else:
            requested = []
            for value in (parts or ([part_type] if part_type else [])):
                key = normalize_part_key(value)
                if key in ('shirt', 'pants', 'jacket', 'single') and key not in requested:
                    requested.append(key)
            if is_custom:
                if not requested:
                    requested = [
                        p for p in (get_model_parts(model) or ['shirt'])
                        if p in ('shirt', 'pants', 'jacket', 'single')
                    ] or ['shirt']
            else:
                if not requested:
                    requested = [part for part, st in stages.items() if st == 'ironing']
                if not requested:
                    raise ValueError('لا توجد قطعة في مرحلة المكواة لتسجيل دخولها')

            for part in requested:
                fin_rec = FinishingRecord.objects.filter(
                    model=model, part_type=part
                ).only('pieces_count').first()
                default_pcs = (
                    int(fin_rec.pieces_count or 0) if fin_rec and int(fin_rec.pieces_count or 0) > 0
                    else _model_part_pieces(model, part)
                )
                lbl = (
                    clean_piece_label
                    if (clean_piece_label and len(requested) == 1)
                    else PART_LABELS.get(part, part)
                )
                targets.append({
                    'part_key': part,
                    'piece_label': lbl[:100],
                    'routing_group': None,
                    'routing_piece': None,
                    'default_pieces': default_pcs,
                    'legacy_stage_key': part,
                })

        if is_custom:
            from .models_production import ModelRoutingPiece
            from .services_routing import get_piece_current_step
            custom_pieces = list(ModelRoutingPiece.objects.filter(model_item=model).prefetch_related('steps'))
            if routing_group is not None:
                scoped_pieces = [p for p in custom_pieces if p.group_id == routing_group.pk]
            elif routing_piece is not None:
                scoped_pieces = [p for p in custom_pieces if p.pk == routing_piece.pk]
            else:
                scoped_pieces = custom_pieces
            has_ironing_ready = any(
                (st := get_piece_current_step(p)) is not None and st.stage_key == 'ironing'
                for p in scoped_pieces
            )
            if not has_ironing_ready:
                raise ValueError('لا توجد قطع وصلت إلى مرحلة المكواة في خط سير الموديل حالياً.')
        else:
            # Never pull a part back: parts already sent to packaging keep their stage.
            targets = [
                t for t in targets
                if _stage_index(stages.get(t['legacy_stage_key'], 'cutting')) <= _stage_index('ironing')
            ]
            if not targets:
                raise ValueError('القطع المحددة تجاوزت مرحلة المكواة بالفعل')
            not_ready = [t['legacy_stage_key'] for t in targets if stages.get(t['legacy_stage_key']) != 'ironing']
            if not_ready:
                labels = ' / '.join(PART_LABELS.get(part, part) for part in not_ready)
                raise ValueError(f"لا يمكن بدء المكواة قبل استلام ({labels}) من التشطيب")

        records = []
        part_totals = []
        part_keys_out = []
        split_explicit_total = (
            round(float(total_iron_cost) / len(targets), 2)
            if (unit_cost == 0 and total_iron_cost > 0 and len(targets) > 1)
            else total_cost
        )
        for target in targets:
            part = target['part_key']
            part_keys_out.append(part)
            resolved_pieces = (
                explicit_pieces if explicit_pieces is not None else int(target['default_pieces'] or 0)
            )
            part_unit_cost, part_total_cost = resolve_cost_values(
                cost_per_piece, split_explicit_total, pieces_count=resolved_pieces
            )
            part_totals.append(part_total_cost)
            record, created = AssemblyStageRecord.objects.get_or_create(
                model=model,
                stage='ironing',
                part_type=part,
                defaults={
                    'piece_label': target['piece_label'],
                    'routing_group': target['routing_group'],
                    'routing_piece': target['routing_piece'],
                    'pieces_count': resolved_pieces,
                    'daily_log_reminder_enabled': reminder_val,
                    'entry_date': entry,
                    'expected_exit_date': expected,
                    'vendor_name': clean_vendor,
                    'workshop': workshop,
                    'notes': clean_notes or None,
                    'cost_per_piece': part_unit_cost,
                    'total_cost': part_total_cost,
                },
            )
            if not created:
                record.entry_date = record.entry_date or entry
                if expected:
                    record.expected_exit_date = expected
                if clean_vendor:
                    record.vendor_name = clean_vendor
                if workshop is not None:
                    record.workshop = workshop
                if clean_notes:
                    record.notes = clean_notes
                if target['routing_group'] is not None:
                    record.routing_group = target['routing_group']
                if target['routing_piece'] is not None:
                    record.routing_piece = target['routing_piece']
                if clean_piece_label or not record.piece_label:
                    record.piece_label = target['piece_label']
                if explicit_pieces is not None:
                    record.pieces_count = explicit_pieces
                elif not int(record.pieces_count or 0) and resolved_pieces > 0:
                    record.pieces_count = resolved_pieces
                if reminder_explicit:
                    record.daily_log_reminder_enabled = reminder_val
                if part_unit_cost or part_total_cost:
                    record.cost_per_piece = part_unit_cost
                    record.total_cost = part_total_cost
                record.save()
            legacy_k = target['legacy_stage_key']
            if not is_custom and (legacy_k in stages or legacy_k in ('shirt', 'pants', 'jacket', 'single')):
                stages[legacy_k] = 'ironing'
            records.append(record)

        # دائماً نحسب الإجمالي من مجموع تكلفة قطع كل الأجزاء على الباك إند (ولا يُصفّر بصفر من الواجهة).
        if total_cost in (None, '', 0, '0', 0.0) or unit_cost > 0:
            total_iron_cost = round(sum(part_totals), 2)

        model.part_stages = stages
        model._skip_timeline_signal = True
        model.save()
        if is_custom:
            from .services_routing import sync_custom_model_status
            sync_custom_model_status(model, save=True)
        else:
            sync_model_status_from_part_stages(model)

        labels = ' / '.join(record.stage_label for record in records)
        tl_notes = f"تم تسجيل دخول [{labels}] إلى قسم المكواة بتاريخ {entry.isoformat()}"
        if clean_vendor:
            tl_notes += f" | الجهة: {clean_vendor}"
        if expected:
            tl_notes += f" - الخروج المتوقع: {expected.isoformat()}"
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم المكواة',
            title=f'دخول المكواة: {labels}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'ironing_start',
                'record_ids': [record.client_id or str(record.id) for record in records],
                'parts': part_keys_out,
                'pieces_count': sum(int(r.pieces_count or 0) for r in records) if len(records) == 1 else None,
                'entry_date': entry.isoformat(),
                'expected_exit_date': expected.isoformat() if expected else '',
                'vendor_name': clean_vendor,
                'worker_notes': clean_notes,
                'operator_name': user_name,
                'cost_per_piece': unit_cost,
                'total_cost': total_iron_cost,
            },
        )
    return records


def receive_ironing_service(record_id, actual_exit_date=None, notes=None,
                            user_name='مسؤول المكواة'):
    """Completes the ironing of one part / routing unit and moves ONLY that unit to packaging."""
    target = resolve_by_id(AssemblyStageRecord, record_id)
    if not target or target.stage != 'ironing':
        raise ValueError('سجل المكواة غير موجود')

    actual = _parse_date_value(actual_exit_date) or date.today()
    clean_notes = (notes or '').strip()
    with transaction.atomic():
        record = AssemblyStageRecord.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
        if record.actual_exit_date is not None:
            return record
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=record.model_id)
        record.actual_exit_date = actual
        if clean_notes:
            record.notes = _append_receive_note(record.notes, clean_notes)
        record.save()

        # Promote ONLY this part / routing unit to packaging; sibling parts keep their stage.
        if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
            from .services_routing import (
                advance_custom_model_pieces_at_stage,
                advance_routing_group_stage,
                advance_routing_piece,
                sync_custom_model_status,
            )
            if record.routing_group_id:
                advance_routing_group_stage(model, record.routing_group_id, 'ironing')
            elif record.routing_piece_id:
                advance_routing_piece(record.routing_piece_id, 'ironing')
            else:
                advance_custom_model_pieces_at_stage(model, 'ironing', part_type=record.part_type)
            sync_custom_model_status(model, save=True)
        else:
            ensure_part_stages(model)
            sync_model_status_from_part_stages(model)

        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        label = record.stage_label
        tl_notes = f"تم استلام [{label}] من المكواة بتاريخ {actual.isoformat()}"
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم المكواة',
            title=f'استلام [{label}] من المكواة',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'ironing_receive',
                'record_id': record.client_id or str(record.id),
                'part_type': record.part_type,
                'piece_label': record.piece_label or record.get_part_type_display(),
                'entry_date': record.entry_date.isoformat() if record.entry_date else '',
                'expected_exit_date': record.expected_exit_date.isoformat() if record.expected_exit_date else '',
                'actual_exit_date': actual.isoformat(),
                'next_stage': 'packaging',
                'worker_notes': clean_notes,
                'operator_name': user_name,
            },
        )
    return record


class PackagingStockShortageError(ValueError):
    """خطأ يُرفع عند عدم كفاية رصيد خامات التغليف لدخول مرحلة التعبئة والتغليف."""
    def __init__(self, message, shortages=None):
        super().__init__(message)
        self.shortages = shortages or []


def _model_sets_count(model) -> int:
    """عدد الأطقم الفعلي للموديل (للتعبئة والتغليف والدَست)."""
    summary_info = model_part_summary(model)
    return (
        int(summary_info.get('finished_good_sets') or 0)
        or int(summary_info.get('completed_sets') or 0)
        or int(getattr(model, 'total_cut_pieces', 0) or 0)
        or int(getattr(model, 'target_cut_quantity', 0) or 0)
        or 0
    )


def _model_size_group_keys(model) -> set:
    """كل المفاتيح الممكنة لفئة مقاس الموديل (client_id و pk) لضمان التطابق الدقيق."""
    raw = str(getattr(model, 'size_category_id', '') or '').strip()
    keys = set()
    if not raw:
        return keys
    keys.add(raw)
    size_obj = resolve_by_id(SizeDef, raw)
    if size_obj is not None:
        keys.add(str(size_obj.pk))
        if size_obj.client_id:
            keys.add(str(size_obj.client_id))
    return keys


def calculate_model_packaging_materials(model, sets_count=None):
    """
    يحسب خامات التعبئة والتغليف المطلوبة لموديل محدد بناءً على فئة مقاساته
    والقواعد المفعّلة (PackagingMaterialRule / PackagingMaterialSizeRule) وعدد الأطقم الفعلي.
    """
    qty_sets = _model_sets_count(model) if sets_count is None else max(0, int(sets_count or 0))
    if qty_sets <= 0:
        return []

    size_keys = _model_size_group_keys(model)
    requirements = []

    rules = (
        PackagingMaterialRule.objects.filter(is_active=True)
        .prefetch_related('size_rules')
        .order_by('id')
    )
    for rule in rules:
        size_rules = list(rule.size_rules.all())
        if not size_rules:
            continue

        applicable_groups = [
            str(g).strip()
            for g in (rule.applicable_size_groups if isinstance(rule.applicable_size_groups, list) else [])
            if str(g).strip()
        ]
        # نطابق أولاً صف المقاس المخصص لفئة مقاس الموديل، وإلا الصف العام (size_group_id='').
        matched_rows = [
            row for row in size_rules
            if (row.size_group_id or '').strip() and (row.size_group_id or '').strip() in size_keys
        ]
        if not matched_rows:
            general_rows = [row for row in size_rules if not (row.size_group_id or '').strip()]
            if general_rows:
                if not applicable_groups or (size_keys and any(k in applicable_groups for k in size_keys)):
                    matched_rows = general_rows

        for row in matched_rows:
            consumption_dec = Decimal(str(row.consumption_per_piece or 0))
            if consumption_dec <= Decimal('0'):
                continue
            required_dec = (Decimal(qty_sets) * consumption_dec).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
            if required_dec <= Decimal('0'):
                continue
            requirements.append({
                'size_rule': row,
                'size_rule_pk': row.pk,
                'rule': rule,
                'material_name': rule.label,
                'unit': rule.unit or 'قطعة',
                'size_group_name': row.size_group_name or 'كل المقاسات',
                'dimensions_spec': row.dimensions_spec or '',
                'consumption_per_piece': float(consumption_dec),
                'sets_count': qty_sets,
                'required': float(required_dec),
                'required_dec': required_dec,
            })

    return requirements


def _validate_and_deduct_packaging_materials(model, sets_count, now_str):
    """
    داخل transaction.atomic(): يقفل صفوف أرصدة خامات التغليف المطلوبة بـ select_for_update(of=('self',))،
    يرفض العملية بخطأ عربي تفصيلي عند وجود أي عجز، وإلا يخصم تلقائياً ويسجّل الحركات بدقة Decimal('0.001').
    """
    required_items = calculate_model_packaging_materials(model, sets_count=sets_count)
    if not required_items:
        return []

    q3 = Decimal('0.001')
    pks = sorted({item['size_rule_pk'] for item in required_items})
    locked_map = {
        sr.pk: sr
        for sr in PackagingMaterialSizeRule.objects.select_for_update(of=('self',))
        .select_related('rule')
        .filter(pk__in=pks)
        .order_by('pk')
    }

    # تجميع المطلوب لكل صف (تحسباً لتكرار صف واحد)
    total_needed_by_pk = {}
    meta_by_pk = {}
    for item in required_items:
        pk = item['size_rule_pk']
        item_req_dec = item.get('required_dec')
        if item_req_dec is None:
            item_req_dec = Decimal(str(item['required'] or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        total_needed_by_pk[pk] = (
            total_needed_by_pk.get(pk, Decimal('0.000')) + item_req_dec
        ).quantize(q3, rounding=ROUND_HALF_UP)
        meta_by_pk[pk] = item

    shortages = []
    for pk in pks:
        sr = locked_map.get(pk)
        if sr is None:
            continue
        meta = meta_by_pk[pk]
        required_dec = total_needed_by_pk[pk]
        available_dec = Decimal(str(sr.current_stock or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        if available_dec < required_dec:
            shortage_dec = max(Decimal('0.000'), (required_dec - available_dec).quantize(q3, rounding=ROUND_HALF_UP))
            shortages.append({
                'size_rule_id': sr.client_id or str(sr.pk),
                'material_name': meta['material_name'],
                'size_group_name': meta['size_group_name'],
                'dimensions_spec': meta['dimensions_spec'],
                'unit': meta['unit'],
                'required': float(required_dec),
                'available': float(available_dec),
                'shortage': float(shortage_dec),
            })

    if shortages:
        lines = [
            (
                f"• {s['material_name']}"
                + (f" ({s['size_group_name']})" if s['size_group_name'] else '')
                + f": المطلوب {s['required']:g} {s['unit']} — المتاح {s['available']:g} {s['unit']}"
                + f" — العجز {s['shortage']:g} {s['unit']}"
            )
            for s in shortages
        ]
        message = (
            f"لا يمكن إدخال الموديل ({model.model_code}) لمرحلة التعبئة والتغليف بسبب نقص رصيد خامات التغليف:\n"
            + "\n".join(lines)
        )
        raise PackagingStockShortageError(message, shortages=shortages)

    deducted_details = []
    for pk in pks:
        sr = locked_map.get(pk)
        if sr is None:
            continue
        meta = meta_by_pk[pk]
        required_dec = total_needed_by_pk[pk]
        old_stock_dec = Decimal(str(sr.current_stock or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        new_stock_dec = max(Decimal('0.000'), (old_stock_dec - required_dec).quantize(q3, rounding=ROUND_HALF_UP))
        sr.current_stock = float(new_stock_dec)
        sr.save(update_fields=['current_stock', 'updated_at'])

        PackagingMaterialTransaction.objects.create(
            size_rule=sr,
            operation='deduct',
            amount=float(required_dec),
            price_per_unit=sr.price_per_unit or Decimal('0.00'),
            model=model,
            model_code_ref=model.model_code,
            notes=(
                f"خصم تلقائي عند دخول التعبئة والتغليف — موديل {model.model_code} "
                f"({sets_count} طقم × {meta['consumption_per_piece']:g})"
            ),
            timestamp=now_str,
        )
        deducted_details.append({
            'size_rule_id': sr.client_id or str(sr.pk),
            'material_name': meta['material_name'],
            'size_group_name': meta['size_group_name'],
            'dimensions_spec': meta['dimensions_spec'],
            'unit': meta['unit'],
            'amount': float(required_dec),
            'old_stock': float(old_stock_dec),
            'new_stock': float(new_stock_dec),
        })

    return deducted_details


def start_assembly_stage_service(model, stage, entry_date=None, expected_exit_date=None,
                                 notes=None, vendor_name=None, part_type=None,
                                 user_name='مسؤول الأسمبلي', cost_per_piece=0.0, total_cost=None,
                                 workshop=None, completed_pieces=None, expected_pieces=None,
                                 pieces_count=None, routing_group_id=None, routing_piece_id=None,
                                 piece_label=None, daily_log_reminder_enabled=None):
    """
    Starts (or updates) one assembly stage (ironing / packaging / dest).

    * ironing   → delegates to start_ironing_service (tracked per garment part / routing unit).
    * packaging → model-level, allowed only once every part reached packaging.
                  Enforces strict packaging-material stock gate and auto-deducts
                  required materials once (guarded by ``materials_deducted``).
    * dest      → model-level, gated by the packaging requirements.
                  Tracks expected_pieces vs completed_pieces and auto-computes shortage.
    """
    if not model:
        raise ValueError('الموديل غير موجود')
    if stage == 'packing':
        stage = 'packaging'
    if stage not in ASSEMBLY_STAGE_STATUS:
        raise ValueError('مرحلة الأسمبلي غير معروفة')

    if stage == 'ironing':
        records = start_ironing_service(
            model,
            part_type=part_type,
            entry_date=entry_date,
            expected_exit_date=expected_exit_date,
            notes=notes,
            vendor_name=vendor_name,
            user_name=user_name,
            cost_per_piece=cost_per_piece,
            total_cost=total_cost,
            workshop=workshop,
            pieces_count=pieces_count,
            routing_group_id=routing_group_id,
            routing_piece_id=routing_piece_id,
            piece_label=piece_label,
            daily_log_reminder_enabled=daily_log_reminder_enabled,
        )
        return records[0] if records else None

    is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
    if stage == 'packaging':
        if is_custom:
            from .models_production import ModelRoutingPiece
            from .services_routing import ROUTING_STAGE_LABELS, ROUTING_STAGE_ORDER_MAP, get_piece_current_step
            custom_pieces = list(ModelRoutingPiece.objects.filter(model_item=model).prefetch_related('steps'))
            pack_ord = ROUTING_STAGE_ORDER_MAP.get('packaging', 9)
            not_ready_names = []
            for p in custom_pieces:
                st = get_piece_current_step(p)
                if st is not None and ROUTING_STAGE_ORDER_MAP.get(st.stage_key, 0) < pack_ord:
                    not_ready_names.append(f"{p.name} ({st.label or ROUTING_STAGE_LABELS.get(st.stage_key, st.stage_key)})")
            if not_ready_names:
                raise ValueError(
                    f"لا يمكن بدء التعبئة والتغليف قبل وصول كل القطع. في الانتظار: {' / '.join(not_ready_names)}"
                )
        else:
            readiness = packaging_readiness(model)
            if not readiness['all_ready']:
                waiting = ' / '.join(item['label'] for item in readiness['waiting_parts'])
                raise ValueError(
                    f"لا يمكن بدء التعبئة والتغليف قبل وصول كل القطع. في الانتظار: {waiting}"
                )

    if stage == 'dest':
        if is_custom:
            from .models_production import ModelRoutingPiece
            from .services_routing import ROUTING_STAGE_LABELS, ROUTING_STAGE_ORDER_MAP, get_piece_current_step
            custom_pieces = list(ModelRoutingPiece.objects.filter(model_item=model).prefetch_related('steps'))
            doz_ord = ROUTING_STAGE_ORDER_MAP.get('dozens', 10)
            not_ready_names = []
            for p in custom_pieces:
                st = get_piece_current_step(p)
                if st is not None and ROUTING_STAGE_ORDER_MAP.get(st.stage_key, 0) < doz_ord:
                    not_ready_names.append(f"{p.name} ({st.label or ROUTING_STAGE_LABELS.get(st.stage_key, st.stage_key)})")
            if not_ready_names:
                raise ValueError(
                    f"لا يمكن بدء الدَست قبل اكتمال التعبئة والتغليف لجميع القطع. في الانتظار: {' / '.join(not_ready_names)}"
                )
        else:
            ensure_part_stages(model)
            current_stages = get_part_stages(model)
            waiting_dest = [
                PART_LABELS.get(part, part)
                for part, st in current_stages.items()
                if _stage_index(st) < _stage_index('dest')
            ]
            if waiting_dest:
                raise ValueError(
                    f"لا يمكن بدء الدَست قبل اكتمال التعبئة والتغليف لجميع القطع. في الانتظار: {' / '.join(waiting_dest)}"
                )
        summary = packaging_requirement_summary(model)
        if not summary['is_complete']:
            missing = ' / '.join(summary['missing_steps'])
            raise ValueError(
                f"لا يمكن بدء الدَست: متطلبات الأمبالاج غير مكتملة. المتبقي: {missing}"
            )

    clean_notes = (notes or '').strip()
    clean_vendor = (vendor_name or '').strip()
    entry = _parse_date_value(entry_date) or date.today()
    expected = _parse_date_value(expected_exit_date)
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

    parsed_completed = None
    if completed_pieces not in (None, ''):
        try:
            parsed_completed = max(0, int(float(completed_pieces)))
        except (TypeError, ValueError):
            raise ValueError('العدد المنفذ فعلياً يجب أن يكون رقماً صحيحاً غير سالب')

    parsed_expected_override = None
    if expected_pieces not in (None, ''):
        try:
            parsed_expected_override = max(0, int(float(expected_pieces)))
        except (TypeError, ValueError):
            parsed_expected_override = None

    explicit_pieces = None
    if pieces_count not in (None, ''):
        if isinstance(pieces_count, bool):
            raise ValueError('عدد القطع المسلمة للمرحلة غير صالح')
        try:
            explicit_pieces = max(0, int(float(pieces_count)))
        except (TypeError, ValueError):
            raise ValueError('عدد القطع المسلمة للمرحلة يجب أن يكون رقماً صحيحاً غير سالب')

    reminder_explicit = daily_log_reminder_enabled is not None
    reminder_val = True if daily_log_reminder_enabled is None else bool(daily_log_reminder_enabled)

    # اربط الورشة المسجلة بالاسم إن لم تُمرَّر صريحاً، مع الإبقاء على الاسم النصي كما هو.
    if workshop is None and clean_vendor:
        workshop = Workshop.objects.filter(name__iexact=clean_vendor).first()

    deducted_now = []
    with transaction.atomic():
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        stage_pieces = _model_sets_count(model)
        resolved_pieces = explicit_pieces if explicit_pieces is not None else stage_pieces
        unit_cost, total_stage_cost = resolve_cost_values(
            cost_per_piece, total_cost, pieces_count=resolved_pieces
        )

        record = (
            AssemblyStageRecord.objects.select_for_update(of=('self',))
            .filter(model=model, stage=stage, part_type='')
            .first()
        )
        created = record is None

        # بوابة فحص وخصم خامات التعبئة والتغليف تلقائياً (مرة واحدة فقط لمنع الخصم المزدوج).
        if stage == 'packaging' and (created or not record.materials_deducted):
            deducted_now = _validate_and_deduct_packaging_materials(
                model, sets_count=resolved_pieces or stage_pieces, now_str=now_str
            )

        if created:
            dest_expected = (
                parsed_expected_override
                if parsed_expected_override is not None
                else (stage_pieces if stage == 'dest' else 0)
            )
            record = AssemblyStageRecord.objects.create(
                model=model,
                stage=stage,
                part_type='',
                piece_label=(piece_label or '').strip()[:100],
                pieces_count=resolved_pieces if stage == 'packaging' else 0,
                daily_log_reminder_enabled=reminder_val,
                entry_date=entry,
                expected_exit_date=expected,
                vendor_name=clean_vendor,
                workshop=workshop,
                notes=clean_notes or None,
                cost_per_piece=unit_cost,
                total_cost=total_stage_cost,
                materials_deducted=(stage == 'packaging'),
                materials_deducted_details=deducted_now if stage == 'packaging' else [],
                expected_pieces=dest_expected if stage == 'dest' else 0,
                completed_pieces=parsed_completed if stage == 'dest' else None,
            )
        else:
            record.entry_date = record.entry_date or entry
            if expected:
                record.expected_exit_date = expected
            if clean_vendor:
                record.vendor_name = clean_vendor
            if workshop is not None:
                record.workshop = workshop
            if clean_notes:
                record.notes = clean_notes
            if explicit_pieces is not None and stage == 'packaging':
                record.pieces_count = explicit_pieces
            elif stage == 'packaging' and not int(record.pieces_count or 0) and resolved_pieces > 0:
                record.pieces_count = resolved_pieces
            if reminder_explicit:
                record.daily_log_reminder_enabled = reminder_val
            if unit_cost or total_stage_cost:
                record.cost_per_piece = unit_cost
                record.total_cost = total_stage_cost
            if stage == 'packaging' and not record.materials_deducted:
                record.materials_deducted = True
                record.materials_deducted_details = deducted_now
            if stage == 'dest':
                if parsed_expected_override is not None:
                    record.expected_pieces = parsed_expected_override
                elif not record.expected_pieces:
                    record.expected_pieces = stage_pieces
                if parsed_completed is not None:
                    record.completed_pieces = parsed_completed
            record.save()

        ensure_part_stages(model)
        if is_custom:
            from .services_routing import sync_custom_model_status
            sync_custom_model_status(model, save=True)
        else:
            sync_model_status_from_part_stages(model)

        label = ASSEMBLY_STAGE_LABELS.get(stage, stage)
        tl_notes = f"تم تسجيل دخول الموديل إلى {label} بتاريخ {entry.isoformat()}"
        if clean_vendor:
            tl_notes += f" | الجهة: {clean_vendor}"
        if expected:
            tl_notes += f" - الخروج المتوقع: {expected.isoformat()}"
        if stage == 'packaging' and deducted_now:
            deducted_summary = '، '.join(
                f"{item['material_name']} ({item['amount']:g} {item['unit']})"
                for item in deducted_now
            )
            tl_notes += f" | خصم خامات التغليف تلقائياً: {deducted_summary}"
        if stage == 'dest' and record.completed_pieces is not None:
            tl_notes += (
                f" | المتوقع: {record.expected_pieces} — المنفذ: {record.completed_pieces}"
                f" — العجز: {record.shortage_pieces}"
            )
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage=label,
            title=f'دخول {label}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'assembly_stage_start',
                'record_id': record.client_id or str(record.id),
                'stage': stage,
                'stage_label': label,
                'entry_date': entry.isoformat(),
                'expected_exit_date': expected.isoformat() if expected else '',
                'vendor_name': clean_vendor,
                'worker_notes': clean_notes,
                'operator_name': user_name,
                'cost_per_piece': unit_cost,
                'total_cost': total_stage_cost,
                'materials_deducted': bool(record.materials_deducted),
                'materials_deducted_details': deducted_now,
                'expected_pieces': int(record.expected_pieces or 0),
                'completed_pieces': record.completed_pieces,
                'shortage_pieces': int(record.shortage_pieces or 0),
            },
        )
    # نُرفق الخامات التي خُصمت في هذه العملية فقط لتسجيلها في AuditLog من الـ View.
    record._deducted_now = deducted_now
    return record


def receive_assembly_stage_service(record_id, actual_exit_date=None, notes=None,
                                   user_name='مسؤول الأسمبلي', completed_pieces=None,
                                   packaging_variance_matrix=None):
    """
    Completes an assembly stage record and promotes the model to the next stage
    (dest → مخزن الإنتاج التام).
    """
    target = resolve_by_id(AssemblyStageRecord, record_id)
    if not target:
        raise ValueError('سجل مرحلة الأسمبلي غير موجود')
    if target.stage == 'ironing':
        return receive_ironing_service(
            record_id,
            actual_exit_date=actual_exit_date,
            notes=notes,
            user_name=user_name,
        )

    actual = _parse_date_value(actual_exit_date) or date.today()
    clean_notes = (notes or '').strip()

    parsed_completed = None
    if completed_pieces not in (None, ''):
        try:
            parsed_completed = max(0, int(float(completed_pieces)))
        except (TypeError, ValueError):
            raise ValueError('العدد المنفذ فعلياً يجب أن يكون رقماً صحيحاً غير سالب')

    if packaging_variance_matrix is not None and not isinstance(packaging_variance_matrix, dict):
        raise ValueError('بيانات مصفوفة فروق وبواقي التعبئة والتغليف غير صالحة')

    with transaction.atomic():
        record = AssemblyStageRecord.objects.select_for_update(of=('self',)).select_related('model').get(pk=target.pk)
        if record.actual_exit_date is not None:
            if record.stage == 'packaging' and packaging_variance_matrix is not None:
                model = ModelItem.objects.select_for_update(of=('self',)).get(pk=record.model_id)
                record._expected_sets_map_override = compute_packaging_expected_sets_map(model)
                record.packaging_variance_matrix = packaging_variance_matrix
                record.save()
                if hasattr(record, '_expected_sets_map_override'):
                    delattr(record, '_expected_sets_map_override')
            return record
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=record.model_id)

        record.actual_exit_date = actual
        if clean_notes:
            record.notes = _append_receive_note(record.notes, clean_notes)

        if record.stage == 'packaging' and packaging_variance_matrix is not None:
            record._expected_sets_map_override = compute_packaging_expected_sets_map(model)
            record.packaging_variance_matrix = packaging_variance_matrix

        if record.stage == 'dest':
            if not record.expected_pieces:
                record.expected_pieces = _model_sets_count(model)
            if parsed_completed is not None:
                record.completed_pieces = parsed_completed
            elif record.completed_pieces is None:
                record.completed_pieces = int(record.expected_pieces or 0)
            cost_dec = Decimal(str(record.cost_per_piece or 0))
            if cost_dec > Decimal('0') and record.completed_pieces is not None:
                record.total_cost = (
                    cost_dec * Decimal(int(record.completed_pieces))
                ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        record.save()
        if hasattr(record, '_expected_sets_map_override'):
            delattr(record, '_expected_sets_map_override')

        # Advance the per-part stages: ironing → that part to packaging,
        # packaging → all parts to dest, dest → all parts completed.
        if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
            from .services_routing import advance_custom_model_pieces_at_stage, sync_custom_model_status
            if record.stage == 'packaging':
                set_all_part_stages(model, 'dest')
                advance_custom_model_pieces_at_stage(model, 'packaging')
            elif record.stage == 'dest':
                set_all_part_stages(model, 'completed')
                advance_custom_model_pieces_at_stage(model, 'dozens')
            else:
                ensure_part_stages(model)
            next_status = sync_custom_model_status(model, save=True)
        else:
            if record.stage == 'packaging':
                set_all_part_stages(model, 'dest')
            elif record.stage == 'dest':
                set_all_part_stages(model, 'completed')
            else:
                ensure_part_stages(model)
            next_status = sync_model_status_from_part_stages(model)

        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        label = record.stage_label
        tl_notes = f"تم استلام الموديل من {label} بتاريخ {actual.isoformat()}"
        if record.stage == 'dest':
            tl_notes += (
                f" | المتوقع: {record.expected_pieces} — المنفذ فعلياً: {record.completed_pieces}"
                f" — العجز: {record.shortage_pieces}"
            )
        elif record.stage == 'packaging' and (
            int(record.total_packed_sets or 0) > 0
            or int(record.total_actual_leftover or 0) > 0
            or int(record.total_variance_diff or 0) != 0
        ):
            diff_val = int(record.total_variance_diff or 0)
            diff_str = f"+{diff_val}" if diff_val > 0 else str(diff_val)
            tl_notes += (
                f" | المعبّأ فعلياً: {int(record.total_packed_sets or 0)}"
                f" — البواقي الفعلية: {int(record.total_actual_leftover or 0)}"
                f" — صافي الفرق: {diff_str}"
            )
        if next_status:
            tl_notes += f" - الحالة الجديدة: {next_status}"
        if clean_notes:
            tl_notes += f" | ملاحظات: {clean_notes}"

        ModelTimeline.objects.create(
            model=model,
            stage=label,
            title=f'استلام من {label}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'assembly_stage_receive',
                'record_id': record.client_id or str(record.id),
                'stage': record.stage,
                'stage_label': label,
                'entry_date': record.entry_date.isoformat() if record.entry_date else '',
                'expected_exit_date': record.expected_exit_date.isoformat() if record.expected_exit_date else '',
                'actual_exit_date': actual.isoformat(),
                'expected_pieces': int(record.expected_pieces or 0),
                'completed_pieces': record.completed_pieces,
                'shortage_pieces': int(record.shortage_pieces or 0),
                'total_packed_sets': int(record.total_packed_sets or 0),
                'total_actual_leftover': int(record.total_actual_leftover or 0),
                'total_variance_diff': int(record.total_variance_diff or 0),
                'next_status': next_status or '',
                'worker_notes': clean_notes,
                'operator_name': user_name,
            },
        )
    return record


# ---------------------------------------------------------------------------
# Color × Size Matrix Calculation & Auto-Quantity Resolver (Daily Worker Logs)
# ---------------------------------------------------------------------------

_ARABIC_DIGIT_TRANS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')
_ALL_COLOR_TOKENS = frozenset({'كل الألوان', 'كل الالوان', 'الكل', 'all', 'all colors', '*'})
_ALL_SIZE_TOKENS = frozenset({'كل المقاسات', 'الكل', 'all', 'all sizes', '*'})


def _to_latin_clean(value) -> str:
    return str(value or '').translate(_ARABIC_DIGIT_TRANS).strip()


def _norm_matrix_key(value) -> str:
    return _to_latin_clean(value).lower()


def _clean_layer_color_label(raw_color: str) -> str:
    text = _to_latin_clean(raw_color)
    if not text:
        return ''
    # Strip trailing "(50 راق)" summary markers if derived from CuttingRecord.fabric_color
    idx = text.find('(')
    if idx > 0 and 'راق' in text[idx:]:
        text = text[:idx].strip()
    return text


def _get_ordered_model_sizes(model) -> list:
    size_def = resolve_by_id(SizeDef, getattr(model, 'size_category_id', None))
    if not size_def or not size_def.values:
        return []
    raw_vals = str(size_def.values).replace('،', ',')
    out = []
    seen = set()
    for token in raw_vals.split(','):
        clean = _to_latin_clean(token)
        if not clean:
            continue
        lk = clean.lower()
        if lk not in seen:
            seen.add(lk)
            out.append(clean)
    return out


def build_model_piece_color_size_matrix(
    model,
    part_type: str = '',
    routing_group_id=None,
    routing_piece_id=None,
    batch_pieces_count: int = 0,
) -> dict:
    """
    يحسب مصفوفة (اللون × المقاس) الدقيقة لعدد القطع لقطعة/مجموعة أو للموديل المجمّع (التعبئة والتغليف):
      1. الأولوية الأولى: أحدث سجل فحص وجودة (QCRecord) ينطبق على القطعة/المجموعة
         بترتيب (after_sewing -> after_print -> before_print) إذا توفرت خلايا سليمة موجبة.
      2. الأولوية الثانية: فرشات القص (CuttingRecord، is_sub_cut=False) وصفوف ألوانها
         (CuttingSpreadLayer) بحساب (الراقات × نسبة المقاس) وتجميعها لكل (لون، مقاس).
      3. الأولوية الثالثة (Fallback): ألوان متطلبات الموديل ومقاسات فئته مع توزيع منتظم
         فقط إذا كان batch_pieces_count يقبل القسمة التامة، وإلا تُترك الخلايا 0 للكتابة الحرة.
    """
    ordered_sizes = _get_ordered_model_sizes(model)
    clean_part = str(part_type or '').strip()
    is_converged_model_level = (
        not clean_part and routing_group_id is None and routing_piece_id is None
    )
    is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
    norm_legacy_part = (
        normalize_part_key(clean_part)
        if clean_part and not clean_part.startswith(('grp-', 'pc-'))
        else ''
    )

    def _finalize_matrix(cells_raw: dict, colors_order: list, sizes_order: list, fallback_total: int = 0) -> dict:
        final_colors = []
        seen_c = set()
        for c in list(colors_order) + list(cells_raw.keys()):
            cc = _to_latin_clean(c)
            if not cc:
                continue
            lk = cc.lower()
            if lk not in seen_c:
                seen_c.add(lk)
                final_colors.append(cc)

        final_sizes = []
        seen_s = set()
        extra_sizes = []
        for c_map in cells_raw.values():
            for sk in c_map.keys():
                extra_sizes.append(sk)
        for s in list(sizes_order) + extra_sizes:
            ss = _to_latin_clean(s)
            if not ss:
                continue
            lk = ss.lower()
            if lk not in seen_s:
                seen_s.add(lk)
                final_sizes.append(ss)

        # Normalize cell dict keys cleanly into canonical display keys
        canonical_color = {c.lower(): c for c in final_colors}
        canonical_size = {s.lower(): s for s in final_sizes}

        cells = {c: {s: 0 for s in final_sizes} for c in final_colors}
        for raw_c, s_map in cells_raw.items():
            cc = canonical_color.get(_to_latin_clean(raw_c).lower())
            if not cc:
                continue
            for raw_s, val in s_map.items():
                ss = canonical_size.get(_to_latin_clean(raw_s).lower())
                if not ss:
                    continue
                cells[cc][ss] = cells[cc].get(ss, 0) + max(0, int(val or 0))

        color_totals = {c: sum(cells[c].values()) for c in final_colors}
        size_totals = {
            s: sum(cells[c].get(s, 0) for c in final_colors)
            for s in final_sizes
        }
        computed_total = sum(color_totals.values())
        batch_total = computed_total if computed_total > 0 else max(0, int(fallback_total or 0))
        return {
            'colors': final_colors,
            'sizes': final_sizes,
            'cells': cells,
            'color_totals': color_totals,
            'size_totals': size_totals,
            'batch_total': batch_total,
        }

    # --- Source 1: Latest applicable QCRecord matrix (after_sewing -> after_print -> before_print) ---
    qc_qs = QCRecord.objects.filter(model=model).select_related('routing_piece').order_by('id')
    all_qc = list(qc_qs)

    def _qc_matches_target(rec) -> bool:
        if routing_group_id is not None:
            if rec.routing_piece_id and rec.routing_piece and rec.routing_piece.group_id == int(routing_group_id):
                return True
            return False
        if routing_piece_id is not None:
            return rec.routing_piece_id == int(routing_piece_id)
        if norm_legacy_part:
            return normalize_part_key(rec.part_type or 'shirt') == norm_legacy_part
        return True

    for stage_key in ('after_sewing', 'after_print', 'before_print'):
        stage_rows = [
            r for r in all_qc
            if r.stage == stage_key and int(r.counted_pieces or 0) > 0
            and ((r.color_name or '').strip() or (r.size or '').strip())
        ]
        if not stage_rows:
            continue

        if is_converged_model_level:
            # Converged model-level (Packaging): compute min across garment parts when multi-part
            by_part = {}
            c_order = []
            s_order = list(ordered_sizes)
            for r in stage_rows:
                pk_key = (
                    f'grp-{r.routing_piece.group_id}'
                    if (is_custom and r.routing_piece_id and r.routing_piece and r.routing_piece.group_id)
                    else (
                        f'pc-{r.routing_piece_id}'
                        if (is_custom and r.routing_piece_id)
                        else normalize_part_key(r.part_type or 'shirt')
                    )
                )
                cn = _to_latin_clean(r.color_name) or 'بدون لون'
                sn = _to_latin_clean(r.size) or 'كل المقاسات'
                if cn not in c_order:
                    c_order.append(cn)
                if sn not in s_order:
                    s_order.append(sn)
                by_part.setdefault(pk_key, {}).setdefault(cn, {})
                by_part[pk_key][cn][sn] = by_part[pk_key][cn].get(sn, 0) + int(r.counted_pieces or 0)

            part_keys = list(by_part.keys())
            if part_keys:
                merged = {}
                for cn in c_order:
                    merged[cn] = {}
                    for sn in s_order:
                        if len(part_keys) > 1:
                            vals = [
                                by_part[pk].get(cn, {}).get(sn, 0)
                                for pk in part_keys
                                if cn in by_part[pk]
                            ]
                            merged[cn][sn] = min(vals) if vals else 0
                        else:
                            merged[cn][sn] = by_part[part_keys[0]].get(cn, {}).get(sn, 0)
                mat = _finalize_matrix(merged, c_order, s_order, fallback_total=batch_pieces_count)
                if mat['batch_total'] > 0:
                    return mat
        else:
            matched_rows = [r for r in stage_rows if _qc_matches_target(r)]
            # For custom routing group with multiple sub-pieces in QC, take min across sub-pieces
            if matched_rows:
                c_order = []
                s_order = list(ordered_sizes)
                if routing_group_id is not None:
                    by_sub = {}
                    for r in matched_rows:
                        sub_k = r.routing_piece_id or 0
                        cn = _to_latin_clean(r.color_name) or 'بدون لون'
                        sn = _to_latin_clean(r.size) or 'كل المقاسات'
                        if cn not in c_order:
                            c_order.append(cn)
                        if sn not in s_order:
                            s_order.append(sn)
                        by_sub.setdefault(sub_k, {}).setdefault(cn, {})
                        by_sub[sub_k][cn][sn] = by_sub[sub_k][cn].get(sn, 0) + int(r.counted_pieces or 0)
                    sub_keys = list(by_sub.keys())
                    cells_raw = {}
                    for cn in c_order:
                        cells_raw[cn] = {}
                        for sn in s_order:
                            vals = [
                                by_sub[sk].get(cn, {}).get(sn, 0)
                                for sk in sub_keys
                                if cn in by_sub[sk]
                            ]
                            cells_raw[cn][sn] = min(vals) if vals else 0
                else:
                    cells_raw = {}
                    for r in matched_rows:
                        cn = _to_latin_clean(r.color_name) or 'بدون لون'
                        sn = _to_latin_clean(r.size) or 'كل المقاسات'
                        if cn not in c_order:
                            c_order.append(cn)
                        if sn not in s_order:
                            s_order.append(sn)
                        cells_raw.setdefault(cn, {})
                        cells_raw[cn][sn] = cells_raw[cn].get(sn, 0) + int(r.counted_pieces or 0)
                mat = _finalize_matrix(cells_raw, c_order, s_order, fallback_total=batch_pieces_count)
                if mat['batch_total'] > 0:
                    return mat

    # --- Source 2: CuttingRecord spreads & CuttingSpreadLayer color rows ---
    all_cuts = list(
        CuttingRecord.objects.filter(model=model, is_sub_cut=False)
        .prefetch_related('color_layers')
        .order_by('id')
    )

    def _cut_matches_target(rec) -> bool:
        if routing_group_id is not None:
            return rec.routing_group_id == int(routing_group_id)
        if routing_piece_id is not None:
            return rec.routing_piece_id == int(routing_piece_id)
        if norm_legacy_part:
            return normalize_part_key(rec.part_type or 'shirt') == norm_legacy_part
        return True

    def _accumulate_spreads(spreads_list, sizes_list):
        cells_acc = {}
        c_order = []
        eff_sizes = list(sizes_list) if sizes_list else ['كل المقاسات']
        num_sizes = len(eff_sizes)
        for rec in spreads_list:
            layers = list(rec.color_layers.all())
            ppl = int(rec.pieces_per_layer or 0)
            if layers:
                layer_specs = [
                    (
                        _clean_layer_color_label(lay.color_name),
                        int(lay.layers_count or 0),
                        int(lay.pieces_count or 0),
                    )
                    for lay in layers
                ]
            else:
                fc = _clean_layer_color_label(rec.fabric_color or '')
                layer_specs = [(fc or 'بدون لون', int(rec.layers_count or 0), int(rec.pieces_count or 0))]

            for cname, l_cnt, l_pcs in layer_specs:
                if not cname:
                    continue
                if cname not in c_order:
                    c_order.append(cname)
                total_pcs = l_pcs if l_pcs > 0 else (l_cnt * ppl if (l_cnt > 0 and ppl > 0) else 0)
                if total_pcs <= 0 and l_cnt > 0:
                    total_pcs = l_cnt * num_sizes

                if num_sizes == 1:
                    per_size_counts = [total_pcs]
                elif ppl > 0 and ppl % num_sizes == 0 and l_cnt > 0:
                    ratio = ppl // num_sizes
                    per_size_counts = [l_cnt * ratio] * num_sizes
                elif total_pcs > 0:
                    base, rem = divmod(total_pcs, num_sizes)
                    per_size_counts = [base + (1 if idx < rem else 0) for idx in range(num_sizes)]
                else:
                    per_size_counts = [0] * num_sizes

                cells_acc.setdefault(cname, {})
                for idx, sz in enumerate(eff_sizes):
                    cells_acc[cname][sz] = cells_acc[cname].get(sz, 0) + per_size_counts[idx]
        return cells_acc, c_order, eff_sizes

    if all_cuts:
        if is_converged_model_level:
            cuts_by_unit = {}
            for rec in all_cuts:
                uk = (
                    f'grp-{rec.routing_group_id}'
                    if rec.routing_group_id
                    else (
                        f'pc-{rec.routing_piece_id}'
                        if rec.routing_piece_id
                        else normalize_part_key(rec.part_type or 'shirt')
                    )
                )
                cuts_by_unit.setdefault(uk, []).append(rec)
            unit_keys = list(cuts_by_unit.keys())
            unit_mats = {}
            c_order = []
            eff_sizes = list(ordered_sizes) if ordered_sizes else ['كل المقاسات']
            for uk in unit_keys:
                u_cells, u_colors, u_sizes = _accumulate_spreads(cuts_by_unit[uk], ordered_sizes)
                unit_mats[uk] = u_cells
                for c in u_colors:
                    if c not in c_order:
                        c_order.append(c)
                eff_sizes = u_sizes
            merged = {}
            for cn in c_order:
                merged[cn] = {}
                for sz in eff_sizes:
                    if len(unit_keys) > 1:
                        vals = [
                            unit_mats[uk].get(cn, {}).get(sz, 0)
                            for uk in unit_keys
                            if cn in unit_mats[uk]
                        ]
                        merged[cn][sz] = min(vals) if vals else 0
                    else:
                        merged[cn][sz] = unit_mats[unit_keys[0]].get(cn, {}).get(sz, 0)
            mat = _finalize_matrix(merged, c_order, eff_sizes, fallback_total=batch_pieces_count)
            if mat['batch_total'] > 0:
                return mat
        else:
            scoped_cuts = [r for r in all_cuts if _cut_matches_target(r)]
            if not scoped_cuts:
                scoped_cuts = all_cuts
            c_cells, c_order, eff_sizes = _accumulate_spreads(scoped_cuts, ordered_sizes)
            mat = _finalize_matrix(c_cells, c_order, eff_sizes, fallback_total=batch_pieces_count)
            if mat['batch_total'] > 0:
                return mat

    # --- Source 3: Fallback (Model requirements colors + SizeDef sizes) ---
    req_colors = []
    seen_req_c = set()
    for req in ModelRequirement.objects.filter(model=model).select_related('color').order_by('id'):
        col_obj = getattr(req, 'color', None)
        if col_obj is None:
            continue
        label = _to_latin_clean(getattr(col_obj, 'color_name', '') or getattr(col_obj, 'color_code', ''))
        if label and label.lower() not in seen_req_c:
            seen_req_c.add(label.lower())
            req_colors.append(label)

    cells_fallback = {}
    fallback_batch = max(0, int(batch_pieces_count or 0))
    if req_colors and ordered_sizes:
        total_cells = len(req_colors) * len(ordered_sizes)
        if fallback_batch > 0 and total_cells > 0 and fallback_batch % total_cells == 0:
            per_cell = fallback_batch // total_cells
            for cn in req_colors:
                cells_fallback[cn] = {sz: per_cell for sz in ordered_sizes}
        else:
            for cn in req_colors:
                cells_fallback[cn] = {sz: 0 for sz in ordered_sizes}

    return _finalize_matrix(cells_fallback, req_colors, ordered_sizes, fallback_total=fallback_batch)


def resolve_auto_quantity(matrix: dict, color_name: str, size_name: str) -> int:
    """
    يحسب العدد التلقائي لصف عامل واحد انطلاقاً من مصفوفة (اللون × المقاس):
      - لون محدد + مقاس محدد -> matrix.cells[color][size]
      - لون محدد + ('كل المقاسات' أو '') -> matrix.color_totals[color]
      - ('كل الألوان' أو '') + مقاس محدد -> matrix.size_totals[size]
      - 'كل الألوان' + 'كل المقاسات' -> matrix.batch_total
      - كلاهما فارغ ('', '') -> 0
    """
    if not isinstance(matrix, dict):
        return 0
    raw_c = _to_latin_clean(color_name)
    raw_s = _to_latin_clean(size_name)
    if not raw_c and not raw_s:
        return 0

    norm_c = raw_c.lower()
    norm_s = raw_s.lower()
    is_all_c = (norm_c == '') or (norm_c in _ALL_COLOR_TOKENS)
    is_all_s = (norm_s == '') or (norm_s in _ALL_SIZE_TOKENS)

    if is_all_c and is_all_s:
        return max(0, int(matrix.get('batch_total') or 0))

    cells = matrix.get('cells') or {}
    color_totals = matrix.get('color_totals') or {}
    size_totals = matrix.get('size_totals') or {}

    color_lookup = {_norm_matrix_key(k): k for k in color_totals.keys()}
    for k in cells.keys():
        color_lookup.setdefault(_norm_matrix_key(k), k)
    size_lookup = {_norm_matrix_key(k): k for k in size_totals.keys()}

    matched_c = color_lookup.get(norm_c) if not is_all_c else None
    matched_s = size_lookup.get(norm_s) if not is_all_s else None

    if not is_all_c and is_all_s:
        if matched_c is None:
            return 0
        return max(0, int(color_totals.get(matched_c) or 0))

    if is_all_c and not is_all_s:
        if matched_s is None:
            return 0
        return max(0, int(size_totals.get(matched_s) or 0))

    if matched_c is None:
        return 0
    row_map = cells.get(matched_c) or {}
    if matched_s is not None and matched_s in row_map:
        return max(0, int(row_map.get(matched_s) or 0))
    # Fallback scan inside that color's keys in case size wasn't in size_totals
    for sk, sv in row_map.items():
        if _norm_matrix_key(sk) == norm_s:
            return max(0, int(sv or 0))
    return 0


# ---------------------------------------------------------------------------
# Packaging Expected Breakdown (Expected Sets & Expected Leftovers per Color × Size)
# ---------------------------------------------------------------------------

def _distribute_size_shortage_across_colors(remaining_by_color: dict, colors_order: list, shortage_qty: int) -> dict:
    """
    يوزّع عجز مقاس محدد (مسجل على مستوى المقاس في FinishingRecord.defects_matrix.shortages)
    بشكل تناسبي دقيق (أكبر بواقي) على الألوان ذات الرصيد الموجب لهذا المقاس دون كسور أو تجاوز.
    """
    deductions = {c: 0 for c in colors_order}
    short = max(0, int(shortage_qty or 0))
    if short <= 0:
        return deductions
    positive_colors = [c for c in colors_order if int(remaining_by_color.get(c, 0) or 0) > 0]
    total_rem = sum(int(remaining_by_color.get(c, 0) or 0) for c in positive_colors)
    if total_rem <= 0:
        return deductions
    if short >= total_rem:
        for c in positive_colors:
            deductions[c] = int(remaining_by_color.get(c, 0) or 0)
        return deductions

    remainders = []
    allocated = 0
    for idx, c in enumerate(positive_colors):
        rem_c = int(remaining_by_color.get(c, 0) or 0)
        exact = (short * rem_c) / total_rem
        base = min(rem_c, int(exact))
        deductions[c] = base
        allocated += base
        remainders.append((exact - base, rem_c, -idx, c))

    leftover = short - allocated
    if leftover > 0:
        remainders.sort(reverse=True)
        for _frac, rem_c, _neg_idx, c in remainders:
            if leftover <= 0:
                break
            if deductions[c] < rem_c:
                deductions[c] += 1
                leftover -= 1
    return deductions


def _resolve_model_packaging_units(model) -> list:
    """
    يحدد قائمة القطع/الوحدات المكوّنة للموديل عند مرحلة التعبئة والتغليف:
    - في خط السير الديناميكي (custom): مجموعات خط السير (ModelRoutingGroup) + القطع المنفردة (ModelRoutingPiece).
    - في النظام التقليدي (legacy): قطع الموديل (shirt / pants / jacket / single).
    """
    is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'
    units = []
    if is_custom:
        from .models_production import ModelRoutingGroup, ModelRoutingPiece
        groups = list(ModelRoutingGroup.objects.filter(model_item=model).order_by('sort_order', 'id'))
        standalone = list(
            ModelRoutingPiece.objects.filter(model_item=model, group__isnull=True).order_by('sort_order', 'id')
        )
        for grp in groups:
            units.append({
                'key': f'grp-{grp.pk}',
                'label': _to_latin_clean(grp.name) or f'مجموعة {grp.pk}',
                'part_type': f'grp-{grp.pk}',
                'routing_group_id': grp.pk,
                'routing_piece_id': None,
            })
        for pc in standalone:
            units.append({
                'key': f'pc-{pc.pk}',
                'label': _to_latin_clean(pc.name) or f'قطعة {pc.pk}',
                'part_type': f'pc-{pc.pk}',
                'routing_group_id': None,
                'routing_piece_id': pc.pk,
            })

    if not units:
        parts = get_model_parts(model) or ['single']
        for part in parts:
            norm_p = normalize_part_key(part)
            units.append({
                'key': norm_p,
                'label': PART_LABELS.get(norm_p, norm_p),
                'part_type': norm_p,
                'routing_group_id': None,
                'routing_piece_id': None,
            })
    return units


def compute_packaging_expected_breakdown(model) -> dict:
    """
    يحسب للموديل عند مرحلة التعبئة والتغليف صافي القطع المتاحة لكل قطعة/وحدة ولكل (لون × مقاس):
      - يبدأ الصافي من أحدث عدّ معتمد متوفر للقطعة (after_sewing -> after_print -> before_print -> CuttingRecord)
      - مطروحاً منه أي scrap و shortages مسجّلة في FinishingRecord.defects_matrix لنفس القطعة واللون والمقاس.
      - للموديل متعدد القطع (طقم):
          * expected_sets = min(صافي القطع المتاحة لتلك الخانة)
          * expected_leftovers[part] = صافي القطعة - expected_sets
      - للموديل قطعة واحدة:
          * expected_sets = صافي القطعة، expected_leftovers = 0.
    """
    units = _resolve_model_packaging_units(model)
    part_keys = [u['key'] for u in units]
    is_multi_part = len(units) > 1
    ordered_sizes = _get_ordered_model_sizes(model)

    unit_gross_matrices = {}
    colors_order = []
    seen_colors = set()
    sizes_order = []
    seen_sizes = set()

    def _register_color(raw_c: str):
        cc = _to_latin_clean(raw_c)
        if not cc:
            return
        lk = cc.lower()
        if lk not in seen_colors:
            seen_colors.add(lk)
            colors_order.append(cc)

    def _register_size(raw_s: str):
        ss = _to_latin_clean(raw_s)
        if not ss:
            return
        lk = ss.lower()
        if lk not in seen_sizes:
            seen_sizes.add(lk)
            sizes_order.append(ss)

    for s in ordered_sizes:
        _register_size(s)

    for u in units:
        mat = build_model_piece_color_size_matrix(
            model,
            part_type=u['part_type'],
            routing_group_id=u['routing_group_id'],
            routing_piece_id=u['routing_piece_id'],
            batch_pieces_count=0,
        )
        unit_gross_matrices[u['key']] = mat
        for c in (mat.get('colors') or []):
            _register_color(c)
        for s in (mat.get('sizes') or []):
            _register_size(s)

    finishing_recs = list(FinishingRecord.objects.filter(model=model).order_by('id'))

    def _match_finishing_records_for_unit(unit: dict) -> list:
        rg_id = unit['routing_group_id']
        rp_id = unit['routing_piece_id']
        uk = unit['key']
        matched = []
        for frec in finishing_recs:
            if rg_id is not None:
                if frec.routing_group_id == rg_id or str(frec.part_type or '').strip() == f'grp-{rg_id}':
                    matched.append(frec)
            elif rp_id is not None:
                if frec.routing_piece_id == rp_id or str(frec.part_type or '').strip() == f'pc-{rp_id}':
                    matched.append(frec)
            else:
                if frec.routing_group_id or frec.routing_piece_id:
                    continue
                if normalize_part_key(frec.part_type or 'shirt') == uk:
                    matched.append(frec)
        return matched

    unit_finishing_map = {}
    for u in units:
        matched_recs = _match_finishing_records_for_unit(u)
        unit_finishing_map[u['key']] = matched_recs
        for frec in matched_recs:
            dm = frec.defects_matrix if isinstance(frec.defects_matrix, dict) else {}
            for c in (dm.get('colors') or []):
                _register_color(c)
            for s in (dm.get('sizes') or []):
                _register_size(s)
            if isinstance(dm.get('cells'), dict):
                for ck, smap in dm['cells'].items():
                    _register_color(ck)
                    if isinstance(smap, dict):
                        for sk in smap.keys():
                            _register_size(sk)
            if isinstance(dm.get('shortages'), dict):
                for sk in dm['shortages'].keys():
                    _register_size(sk)

    canon_color = {c.lower(): c for c in colors_order}
    canon_size = {s.lower(): s for s in sizes_order}

    unit_gross = {uk: {c: {s: 0 for s in sizes_order} for c in colors_order} for uk in part_keys}
    unit_scrap = {uk: {c: {s: 0 for s in sizes_order} for c in colors_order} for uk in part_keys}
    unit_shortage = {uk: {c: {s: 0 for s in sizes_order} for c in colors_order} for uk in part_keys}
    unit_net = {uk: {c: {s: 0 for s in sizes_order} for c in colors_order} for uk in part_keys}

    total_finishing_scrap = 0
    total_finishing_shortages = 0

    for u in units:
        uk = u['key']
        raw_cells = (unit_gross_matrices[uk].get('cells') or {})
        for raw_c, s_map in raw_cells.items():
            cc = canon_color.get(_norm_matrix_key(raw_c))
            if not cc or not isinstance(s_map, dict):
                continue
            for raw_s, qty in s_map.items():
                ss = canon_size.get(_norm_matrix_key(raw_s))
                if not ss:
                    continue
                unit_gross[uk][cc][ss] += max(0, int(qty or 0))

        size_level_shortages = {s: 0 for s in sizes_order}
        for frec in unit_finishing_map[uk]:
            dm = frec.defects_matrix if isinstance(frec.defects_matrix, dict) else {}
            dm_cells = dm.get('cells') if isinstance(dm.get('cells'), dict) else {}
            for raw_c, s_map in dm_cells.items():
                cc = canon_color.get(_norm_matrix_key(raw_c))
                if not cc or not isinstance(s_map, dict):
                    continue
                for raw_s, entry in s_map.items():
                    ss = canon_size.get(_norm_matrix_key(raw_s))
                    if not ss or not isinstance(entry, dict):
                        continue
                    scr = max(0, int(entry.get('scrap') or 0))
                    if scr > 0:
                        unit_scrap[uk][cc][ss] += scr
                    cell_sh = max(0, int(entry.get('shortage') or entry.get('shortages') or 0))
                    if cell_sh > 0:
                        unit_shortage[uk][cc][ss] += cell_sh

            dm_shortages = dm.get('shortages') if isinstance(dm.get('shortages'), dict) else {}
            for raw_s, sh_val in dm_shortages.items():
                ss = canon_size.get(_norm_matrix_key(raw_s))
                if not ss:
                    continue
                sh_int = max(0, int(sh_val or 0))
                if sh_int > 0:
                    size_level_shortages[ss] += sh_int

        for ss in sizes_order:
            rem_after_scrap = {}
            for cc in colors_order:
                gross_val = unit_gross[uk][cc][ss]
                scr_val = unit_scrap[uk][cc][ss]
                direct_sh = unit_shortage[uk][cc][ss]
                total_finishing_scrap += scr_val
                rem_after_scrap[cc] = max(0, gross_val - scr_val - direct_sh)

            dist_sh = _distribute_size_shortage_across_colors(
                rem_after_scrap, colors_order, size_level_shortages[ss]
            )
            for cc in colors_order:
                unit_shortage[uk][cc][ss] += dist_sh[cc]
                total_finishing_shortages += unit_shortage[uk][cc][ss]
                unit_net[uk][cc][ss] = max(0, rem_after_scrap[cc] - dist_sh[cc])

    cells = {}
    color_totals = {}
    size_totals = {
        s: {
            'expected_sets': 0,
            'expected_leftovers': {uk: 0 for uk in part_keys},
            'total_expected_leftover': 0,
        }
        for s in sizes_order
    }
    expected_leftovers_by_part = {uk: 0 for uk in part_keys}
    total_expected_sets = 0
    total_expected_leftovers = 0

    for cc in colors_order:
        cells[cc] = {}
        c_sets = 0
        c_left_by_part = {uk: 0 for uk in part_keys}
        c_left_total = 0

        for ss in sizes_order:
            part_net = {uk: unit_net[uk][cc][ss] for uk in part_keys}
            part_gross = {uk: unit_gross[uk][cc][ss] for uk in part_keys}
            part_deductions = {
                uk: {
                    'scrap': unit_scrap[uk][cc][ss],
                    'shortages': unit_shortage[uk][cc][ss],
                }
                for uk in part_keys
            }

            if is_multi_part:
                exp_sets = min(part_net.values()) if part_net else 0
                exp_leftovers = {uk: max(0, part_net[uk] - exp_sets) for uk in part_keys}
            else:
                only_k = part_keys[0]
                exp_sets = part_net[only_k]
                exp_leftovers = {only_k: 0}

            cell_left_sum = sum(exp_leftovers.values())
            cells[cc][ss] = {
                'expected_sets': exp_sets,
                'expected_leftovers': exp_leftovers,
                'total_expected_leftover': cell_left_sum,
                'part_net': part_net,
                'part_gross': part_gross,
                'part_deductions': part_deductions,
            }

            c_sets += exp_sets
            c_left_total += cell_left_sum
            size_totals[ss]['expected_sets'] += exp_sets
            size_totals[ss]['total_expected_leftover'] += cell_left_sum
            total_expected_sets += exp_sets
            total_expected_leftovers += cell_left_sum
            for uk in part_keys:
                lv = exp_leftovers[uk]
                c_left_by_part[uk] += lv
                size_totals[ss]['expected_leftovers'][uk] += lv
                expected_leftovers_by_part[uk] += lv

        color_totals[cc] = {
            'expected_sets': c_sets,
            'expected_leftovers': c_left_by_part,
            'total_expected_leftover': c_left_total,
        }

    return {
        'is_multi_part': is_multi_part,
        'parts': [{'key': u['key'], 'label': u['label']} for u in units],
        'colors': colors_order,
        'sizes': sizes_order,
        'cells': cells,
        'color_totals': color_totals,
        'size_totals': size_totals,
        'expected_leftovers_by_part': expected_leftovers_by_part,
        'total_expected_sets': total_expected_sets,
        'total_expected_leftovers': total_expected_leftovers,
        'total_finishing_scrap': total_finishing_scrap,
        'total_finishing_shortages': total_finishing_shortages,
    }


def compute_packaging_expected_sets_map(model) -> dict:
    """يرجع خريطة مبسطة {(norm_color, norm_size): expected_sets} لاستخدامها في حساب الفروق عند الحفظ."""
    breakdown = compute_packaging_expected_breakdown(model)
    out = {}
    for color, size_map in (breakdown.get('cells') or {}).items():
        ck = _norm_matrix_key(color)
        for size, cell in (size_map or {}).items():
            sk = _norm_matrix_key(size)
            if ck and sk:
                out[(ck, sk)] = int(cell.get('expected_sets') or 0)
    return out


# ---------------------------------------------------------------------------
# Skip-Stage Services (تخطي التشطيب إلى المكواة / تخطي المكواة إلى التعبئة والتغليف)
# ---------------------------------------------------------------------------

def skip_finishing_service(
    model,
    *,
    part_type=None,
    piece_label=None,
    routing_group_id=None,
    routing_piece_id=None,
    reason='',
    user_name='مسؤول التشطيب',
):
    """
    يتخطى مرحلة التشطيب لقطعة أو مجموعة واحدة فقط وينقلها مباشرةً إلى مرحلة المكواة
    (أو الخطوة التالية في خط السير الديناميكي)، مع منع التخطي إذا كان هناك سجل تشطيب مفتوح.
    """
    if not model:
        raise ValueError('الموديل غير موجود')

    clean_reason = str(reason or '').strip()
    clean_label = str(piece_label or '').strip()[:100]
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

    with transaction.atomic():
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'

        if is_custom:
            from .models_production import ModelRoutingGroup, ModelRoutingPiece
            from .services_routing import (
                advance_custom_model_pieces_at_stage,
                advance_routing_group_stage,
                advance_routing_piece,
                sync_custom_model_status,
            )

            rg_id = int(routing_group_id) if routing_group_id not in (None, '') else None
            rp_id = int(routing_piece_id) if routing_piece_id not in (None, '') else None

            if rg_id is not None:
                grp = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
                if not grp:
                    raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
                if FinishingRecord.objects.filter(
                    model=model, routing_group_id=rg_id, actual_exit_date__isnull=True
                ).exists() or FinishingRecord.objects.filter(
                    model=model, part_type=f'grp-{rg_id}', actual_exit_date__isnull=True
                ).exists():
                    raise ValueError('لا يمكن تخطي التشطيب لوجود تشغيلة تشطيب مفتوحة لم تُستلم بعد لهذه المجموعة.')
                transitions = advance_routing_group_stage(model, rg_id, 'finishing')
                if not transitions:
                    raise ValueError(f'المجموعة «{grp.name}» لا تقف حالياً على مرحلة التشطيب.')
                resolved_label = clean_label or grp.name
                resolved_part = f'grp-{rg_id}'
                next_stage_label = transitions[0].get('next_stage_label') or 'المكواة'
            elif rp_id is not None:
                pc = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
                if not pc:
                    raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')
                if FinishingRecord.objects.filter(
                    model=model, routing_piece_id=rp_id, actual_exit_date__isnull=True
                ).exists() or FinishingRecord.objects.filter(
                    model=model, part_type=f'pc-{rp_id}', actual_exit_date__isnull=True
                ).exists():
                    raise ValueError('لا يمكن تخطي التشطيب لوجود تشغيلة تشطيب مفتوحة لم تُستلم بعد لهذه القطعة.')
                res = advance_routing_piece(pc, 'finishing')
                if not res.get('advanced'):
                    raise ValueError(f'القطعة «{pc.name}» لا تقف حالياً على مرحلة التشطيب.')
                resolved_label = clean_label or pc.name
                resolved_part = f'pc-{rp_id}'
                next_stage_label = res.get('next_stage_label') or 'المكواة'
            else:
                if FinishingRecord.objects.filter(
                    model=model,
                    part_type=normalize_part_key(part_type or 'shirt'),
                    actual_exit_date__isnull=True,
                ).exists():
                    raise ValueError('لا يمكن تخطي التشطيب لوجود تشغيلة تشطيب مفتوحة لم تُستلم بعد.')
                transitions = advance_custom_model_pieces_at_stage(
                    model, 'finishing', part_type=part_type
                )
                if not transitions:
                    raise ValueError('لا توجد قطع واقفة على مرحلة التشطيب لتخطيها.')
                resolved_part = normalize_part_key(part_type or 'shirt')
                resolved_label = clean_label or PART_LABELS.get(resolved_part, resolved_part)
                next_stage_label = transitions[0].get('next_stage_label') or 'المكواة'

            sync_custom_model_status(model, save=True)
        else:
            ensure_part_stages(model)
            stages = get_part_stages(model)
            if part_type:
                target_part = normalize_part_key(part_type)
            else:
                target_part = next(
                    (p for p, st in stages.items() if st in ('finishing', 'qc_after_sewing')),
                    (get_model_parts(model) or ['shirt'])[0],
                )

            cur_stage = stages.get(target_part, 'cutting')
            if _stage_index(cur_stage) < _stage_index('qc_after_sewing'):
                raise ValueError(
                    f"لا يمكن تخطي التشطيب للقطعة ({PART_LABELS.get(target_part, target_part)}) قبل وصولها لمرحلة ما بعد المكن."
                )
            if _stage_index(cur_stage) > _stage_index('finishing'):
                raise ValueError(
                    f"القطعة ({PART_LABELS.get(target_part, target_part)}) تجاوزت مرحلة التشطيب بالفعل."
                )
            if FinishingRecord.objects.filter(
                model=model, part_type=target_part, actual_exit_date__isnull=True
            ).exists():
                raise ValueError(
                    f"لا يمكن تخطي التشطيب للقطعة ({PART_LABELS.get(target_part, target_part)}) لوجود تشغيلة تشطيب مفتوحة لم تُستلم بعد."
                )

            stages[target_part] = 'ironing'
            model.part_stages = stages
            model._skip_timeline_signal = True
            model.save(update_fields=['part_stages', 'updated_at'])
            sync_model_status_from_part_stages(model)

            resolved_part = target_part
            resolved_label = clean_label or PART_LABELS.get(target_part, target_part)
            next_stage_label = 'المكواة'

        tl_notes = f"تم تخطي مرحلة التشطيب للقطعة [{resolved_label}] وتحويلها مباشرة إلى ({next_stage_label})"
        if clean_reason:
            tl_notes += f" | السبب: {clean_reason}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم التشطيب',
            title=f'تخطي التشطيب للقطعة [{resolved_label}] إلى {next_stage_label}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'finishing_skipped',
                'part_type': resolved_part,
                'piece_label': resolved_label,
                'routing_group_id': routing_group_id,
                'routing_piece_id': routing_piece_id,
                'reason': clean_reason,
                'next_stage': 'ironing',
                'operator_name': user_name,
            },
        )

    return {
        'model': model,
        'part_type': resolved_part,
        'piece_label': resolved_label,
        'next_stage_label': next_stage_label,
    }


def skip_ironing_service(
    model,
    *,
    part_type=None,
    piece_label=None,
    routing_group_id=None,
    routing_piece_id=None,
    reason='',
    user_name='مسؤول المكواة',
):
    """
    يتخطى مرحلة المكواة لقطعة أو مجموعة واحدة فقط وينقلها مباشرةً إلى التعبئة والتغليف
    (أو الخطوة التالية في خط السير الديناميكي)، مع منع التخطي إذا كان هناك سجل مكواة مفتوح.
    """
    if not model:
        raise ValueError('الموديل غير موجود')

    clean_reason = str(reason or '').strip()
    clean_label = str(piece_label or '').strip()[:100]
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

    with transaction.atomic():
        model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'

        if is_custom:
            from .models_production import ModelRoutingGroup, ModelRoutingPiece
            from .services_routing import (
                advance_custom_model_pieces_at_stage,
                advance_routing_group_stage,
                advance_routing_piece,
                sync_custom_model_status,
            )

            rg_id = int(routing_group_id) if routing_group_id not in (None, '') else None
            rp_id = int(routing_piece_id) if routing_piece_id not in (None, '') else None

            if rg_id is not None:
                grp = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
                if not grp:
                    raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
                if AssemblyStageRecord.objects.filter(
                    model=model, stage='ironing', routing_group_id=rg_id, actual_exit_date__isnull=True
                ).exists() or AssemblyStageRecord.objects.filter(
                    model=model, stage='ironing', part_type=f'grp-{rg_id}', actual_exit_date__isnull=True
                ).exists():
                    raise ValueError('لا يمكن تخطي المكواة لوجود تشغيلة مكواة مفتوحة لم تُستلم بعد لهذه المجموعة.')
                transitions = advance_routing_group_stage(model, rg_id, 'ironing')
                if not transitions:
                    raise ValueError(f'المجموعة «{grp.name}» لا تقف حالياً على مرحلة المكواة.')
                resolved_label = clean_label or grp.name
                resolved_part = f'grp-{rg_id}'
                next_stage_label = transitions[0].get('next_stage_label') or 'التعبئة والتغليف'
            elif rp_id is not None:
                pc = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
                if not pc:
                    raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')
                if AssemblyStageRecord.objects.filter(
                    model=model, stage='ironing', routing_piece_id=rp_id, actual_exit_date__isnull=True
                ).exists() or AssemblyStageRecord.objects.filter(
                    model=model, stage='ironing', part_type=f'pc-{rp_id}', actual_exit_date__isnull=True
                ).exists():
                    raise ValueError('لا يمكن تخطي المكواة لوجود تشغيلة مكواة مفتوحة لم تُستلم بعد لهذه القطعة.')
                res = advance_routing_piece(pc, 'ironing')
                if not res.get('advanced'):
                    raise ValueError(f'القطعة «{pc.name}» لا تقف حالياً على مرحلة المكواة.')
                resolved_label = clean_label or pc.name
                resolved_part = f'pc-{rp_id}'
                next_stage_label = res.get('next_stage_label') or 'التعبئة والتغليف'
            else:
                norm_pt = normalize_part_key(part_type or 'shirt')
                if AssemblyStageRecord.objects.filter(
                    model=model, stage='ironing', part_type=norm_pt, actual_exit_date__isnull=True
                ).exists():
                    raise ValueError('لا يمكن تخطي المكواة لوجود تشغيلة مكواة مفتوحة لم تُستلم بعد.')
                transitions = advance_custom_model_pieces_at_stage(
                    model, 'ironing', part_type=part_type
                )
                if not transitions:
                    raise ValueError('لا توجد قطع واقفة على مرحلة المكواة لتخطيها.')
                resolved_part = norm_pt
                resolved_label = clean_label or PART_LABELS.get(resolved_part, resolved_part)
                next_stage_label = transitions[0].get('next_stage_label') or 'التعبئة والتغليف'

            sync_custom_model_status(model, save=True)
        else:
            ensure_part_stages(model)
            stages = get_part_stages(model)
            if part_type:
                target_part = normalize_part_key(part_type)
            else:
                target_part = next(
                    (p for p, st in stages.items() if st == 'ironing'),
                    (get_model_parts(model) or ['shirt'])[0],
                )

            cur_stage = stages.get(target_part, 'cutting')
            if _stage_index(cur_stage) < _stage_index('ironing'):
                raise ValueError(
                    f"لا يمكن تخطي المكواة للقطعة ({PART_LABELS.get(target_part, target_part)}) قبل وصولها إلى مرحلة المكواة."
                )
            if _stage_index(cur_stage) > _stage_index('ironing'):
                raise ValueError(
                    f"القطعة ({PART_LABELS.get(target_part, target_part)}) تجاوزت مرحلة المكواة بالفعل."
                )
            if AssemblyStageRecord.objects.filter(
                model=model, stage='ironing', part_type=target_part, actual_exit_date__isnull=True
            ).exists():
                raise ValueError(
                    f"لا يمكن تخطي المكواة للقطعة ({PART_LABELS.get(target_part, target_part)}) لوجود تشغيلة مكواة مفتوحة لم تُستلم بعد."
                )

            stages[target_part] = 'packaging'
            model.part_stages = stages
            model._skip_timeline_signal = True
            model.save(update_fields=['part_stages', 'updated_at'])
            sync_model_status_from_part_stages(model)

            resolved_part = target_part
            resolved_label = clean_label or PART_LABELS.get(target_part, target_part)
            next_stage_label = 'التعبئة والتغليف'

        tl_notes = f"تم تخطي مرحلة المكواة للقطعة [{resolved_label}] وتحويلها مباشرة إلى ({next_stage_label})"
        if clean_reason:
            tl_notes += f" | السبب: {clean_reason}"

        ModelTimeline.objects.create(
            model=model,
            stage='قسم المكواة',
            title=f'تخطي المكواة للقطعة [{resolved_label}] إلى {next_stage_label}',
            notes=tl_notes,
            user=user_name,
            timestamp_str=now_str,
            details={
                'phase_type': 'ironing_skipped',
                'part_type': resolved_part,
                'piece_label': resolved_label,
                'routing_group_id': routing_group_id,
                'routing_piece_id': routing_piece_id,
                'reason': clean_reason,
                'next_stage': 'packaging',
                'operator_name': user_name,
            },
        )

    return {
        'model': model,
        'part_type': resolved_part,
        'piece_label': resolved_label,
        'next_stage_label': next_stage_label,
    }
