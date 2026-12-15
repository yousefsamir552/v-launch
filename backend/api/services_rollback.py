"""
محرك «سجل المراحل والتراجع (History / Undo)» الذري الآمن للموديلات.

يوفر:
- معاينة شاملة للمرحلة الحالية والمسار الزمني والمراحل السابقة المتاحة للتراجع
  مع حصر دقيق للسجلات التي سيتم التراجع عنها (`build_rollback_preview`).
- تنفيذ تراجع ذري (`transaction.atomic()`) يعيد الموديل خطوة أو أكثر للخلف
  مع أخذ Snapshot كامل لكل السجلات والأعداد المتراجع عنها، وعكس استهلاك القماش
  (وخامات التغليف) بأمان تام عند الرجوع لما قبل القص أو التعبئة، وحفظ السجل
  بشكل دائم في كل من `ModelStageRollbackLog` و`AuditLog`.
"""

from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from .audit_utils import log_action, _jsonable
from .models import (
    Accessory,
    AccessoryTransaction,
    AssemblyStageRecord,
    CuttingFabricDisposition,
    CuttingRecord,
    DozenProductionLog,
    DozenProductionRun,
    FabricColor,
    FabricTransaction,
    FinishedGoodsStock,
    FinishingRecord,
    Invoice,
    InvoiceItem,
    ModelAccessory,
    ModelItem,
    ModelStageRollbackLog,
    ModelTimeline,
    PackagingMaterialSizeRule,
    PackagingMaterialTransaction,
    PackagingRequirement,
    PrintDispatch,
    QCRecord,
    SewingDispatch,
    WorkshopEvaluation,
    PART_STAGE_TO_STATUS,
)
from .services_pipeline import (
    PART_LABELS,
    _resolve_refund_supplier,
    ensure_part_stages,
    get_ext_id,
    get_model_parts,
    get_part_stages,
    normalize_part_key,
    recompute_model_part_totals,
    sync_reserved_quantities,
)


ROLLBACK_STAGE_ORDER = [
    'design',
    'cutting',
    'qc_before_print',
    'printing',
    'qc_after_print',
    'sewing',
    'qc_after_sewing',
    'finishing',
    'ironing',
    'packaging',
    'dest',
    'completed',
]

ROLLBACK_STAGE_LABELS = {
    'design': 'مرحلة التصميم',
    'cutting': 'القص',
    'qc_before_print': 'العد قبل الطباعة',
    'printing': 'المطابع والتطريز',
    'qc_after_print': 'العد بعد الطباعة',
    'sewing': 'المكن (الخياطة)',
    'qc_after_sewing': 'العد بعد المكن',
    'finishing': 'التشطيب',
    'ironing': 'المكواة',
    'packaging': 'التعبئة والتغليف',
    'dest': 'الدَست',
    'completed': 'مخزن الإنتاج التام',
}

ROLLBACK_STAGE_TO_STATUS = {
    'design': 'مرحلة التصميم',
    **PART_STAGE_TO_STATUS,
}

STATUS_TO_ROLLBACK_STAGE = {
    'مرحلة التصميم': 'design',
    'تصميم': 'design',
    'في القص': 'cutting',
    'جاري القص': 'cutting',
    'العد قبل الطباعة': 'qc_before_print',
    'فرز قبل الطباعة': 'qc_before_print',
    'فرز وكنترول': 'qc_before_print',
    'فرز وكنترول (قبل الطباعة)': 'qc_before_print',
    'جاهز للطباعة / التجميع': 'printing',
    'في الطباعة والتطريز': 'printing',
    'جاهز للمطبعة': 'printing',
    'مرسل للمطبعة': 'printing',
    'في المطبعة': 'printing',
    'العد بعد الطباعة': 'qc_after_print',
    'جاهز للمكن': 'sewing',
    'في قسم المكن': 'sewing',
    'في قسم المكن (الخياطة)': 'sewing',
    'العد بعد المكن': 'qc_after_sewing',
    'العد بعد المكن (الفحص النهائي)': 'qc_after_sewing',
    'في التشطيب': 'finishing',
    'في المكواة': 'ironing',
    'في التعبئة والتغليف': 'packaging',
    'جاهز للدَست': 'dest',
    'مخزن الإنتاج التام': 'completed',
    'مكتمل الإنتاج': 'completed',
    'مكتمل الإنتاج (مخزن الإنتاج)': 'completed',
}


def _stage_idx(stage: str) -> int:
    try:
        return ROLLBACK_STAGE_ORDER.index(stage)
    except ValueError:
        return 0


def _routing_stage_to_rollback_stage(stage_key: str) -> str:
    raw = str(stage_key or '').strip()
    if raw == 'dozens':
        return 'dest'
    return raw


def _rollback_stage_to_routing_stage(stage_key: str) -> str:
    raw = str(stage_key or '').strip()
    if raw == 'dest':
        return 'dozens'
    return raw


def _snapshot_custom_routing_pieces(model: ModelItem) -> list:
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []
    from .models_production import ModelRoutingPiece
    from .services_routing import ROUTING_STAGE_LABELS, get_piece_current_step, get_piece_ordered_steps

    pieces = list(
        ModelRoutingPiece.objects.filter(model_item=model)
        .select_related('group')
        .prefetch_related('steps')
        .order_by('sort_order', 'id')
    )
    items = []
    for p in pieces:
        steps = get_piece_ordered_steps(p)
        cur_idx = int(p.current_step_index or 1)
        cur_step = get_piece_current_step(p, steps=steps)
        items.append({
            'piece_id': p.pk,
            'piece_name': p.name,
            'group_id': p.group_id,
            'group_name': p.group.name if p.group_id and p.group else '',
            'previous_step_index': cur_idx,
            'current_step_index': cur_idx,
            'current_stage_key': cur_step.stage_key if cur_step is not None else 'completed',
            'current_cycle_number': int(cur_step.cycle_number or 1) if cur_step is not None else 1,
            'current_step_label': (
                cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                if cur_step is not None
                else 'مكتمل'
            ),
            'steps_count': len(steps),
        })
    return items


def _reset_custom_routing_pieces_for_rollback(model: ModelItem, target_stage: str) -> list:
    """
    يعيد ضبط current_step_index لكل ModelRoutingPiece عند التراجع بدون حذف
    تعريفات خط السير (ModelRoutingGroup / ModelRoutingPiece / ModelRoutingStep).
    آمن لـ PostgreSQL (select_for_update بدون outer-join على علاقات nullable).
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []
    from .models_production import ModelRoutingPiece, ModelRoutingStep
    from .services_routing import ROUTING_STAGE_LABELS

    locked_pieces = list(
        ModelRoutingPiece.objects.select_for_update(of=('self',))
        .filter(model_item=model)
        .order_by('sort_order', 'id')
    )
    target_order = _stage_idx(target_stage)
    entries = []
    for p in locked_pieces:
        steps = list(ModelRoutingStep.objects.filter(piece_id=p.pk).order_by('step_index'))
        if not steps:
            continue
        prev_idx = int(p.current_step_index or 1)

        # 1) أول خطوة تطابق target_stage داخل مسار القطعة
        exact_match = next(
            (s for s in steps if _routing_stage_to_rollback_stage(s.stage_key) == target_stage),
            None,
        )
        if exact_match is not None:
            chosen_step = exact_match
        else:
            # 2) أقرب خطوة سابقة لـ target_stage داخل مسار القطعة
            preceding = [
                s for s in steps
                if _stage_idx(_routing_stage_to_rollback_stage(s.stage_key)) < target_order
            ]
            chosen_step = preceding[-1] if preceding else steps[0]

        # لا يجوز أن يقدّم التراجع أي قطعة للأمام أبداً
        new_idx = min(prev_idx, int(chosen_step.step_index))
        new_idx = max(int(steps[0].step_index), new_idx)

        p.current_step_index = new_idx
        p.save(update_fields=['current_step_index'])

        final_step = next((s for s in steps if int(s.step_index) == new_idx), chosen_step)
        entries.append({
            'piece_id': p.pk,
            'piece_name': p.name,
            'group_id': p.group_id,
            'previous_step_index': prev_idx,
            'new_step_index': new_idx,
            'new_stage_key': final_step.stage_key,
            'new_cycle_number': int(final_step.cycle_number or 1),
            'new_step_label': final_step.label or ROUTING_STAGE_LABELS.get(final_step.stage_key, final_step.stage_key),
        })
    return entries


def _get_model_active_sales_info(model: ModelItem) -> dict:
    """
    يفحص وجود مبيعات نشطة للموديل (عبر FinishedGoodsStock.total_sold_pieces > 0
    أو بنود فواتير نشطة InvoiceItem على Invoice.status == 'active') لمنع التراجع
    عن موديل تم بيع قطع منه فعلياً.
    """
    fg = FinishedGoodsStock.objects.filter(model=model).only('total_sold_pieces', 'total_received_pieces').first()
    sold_from_stock = int(getattr(fg, 'total_sold_pieces', 0) or 0) if fg else 0
    active_inv_qs = InvoiceItem.objects.filter(model_item=model, invoice__status=Invoice.STATUS_ACTIVE)
    active_inv_count = active_inv_qs.values('invoice_id').distinct().count()
    sold_from_invoices = int(active_inv_qs.aggregate(t=Sum('quantity_pieces'))['t'] or 0)
    sold_pieces_count = max(sold_from_stock, sold_from_invoices)
    has_active_sales = (sold_from_stock > 0) or (active_inv_count > 0)
    blocked_reason = ''
    if has_active_sales:
        inv_part = f' في {active_inv_count} فاتورة نشطة' if active_inv_count else ''
        blocked_reason = (
            f'لا يمكن التراجع عن مراحل الموديل ({model.model_code}) لأنه تم بيع '
            f'({sold_pieces_count}) قطعة منه{inv_part}. '
            f'يرجى إلغاء فواتير المبيعات النشطة أو إرجاع الكميات المباعة أولاً.'
        )
    return {
        'has_active_sales': has_active_sales,
        'sold_pieces_count': sold_pieces_count,
        'active_invoices_count': active_inv_count,
        'blocked_reason': blocked_reason,
    }


def resolve_model_current_stage(model: ModelItem) -> str:
    """تحديد المرحلة الفعلية الحالية للموديل بدقة من حالته وسجلاته وpart_stages وقطع خط السير."""
    raw_status = (model.status or '').strip()
    raw_part_stages = model.part_stages if isinstance(model.part_stages, dict) else {}
    is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'

    dozen_run = DozenProductionRun.objects.filter(model=model).only('completed_at').first()
    fg_stock = FinishedGoodsStock.objects.filter(model=model).only('total_received_pieces').first()
    has_fg_received = bool(fg_stock is not None and int(fg_stock.total_received_pieces or 0) > 0)

    has_any_prod_record = (
        model.cutting_records.exists()
        or model.qc_records.exists()
        or model.dispatches.exists()
        or model.sewing_dispatches.exists()
        or model.finishing_records.exists()
        or model.assembly_stage_records.exists()
        or dozen_run is not None
        or has_fg_received
    )

    candidates = []
    if is_custom:
        custom_pieces = _snapshot_custom_routing_pieces(model)
        for cp in custom_pieces:
            rb_st = _routing_stage_to_rollback_stage(cp['current_stage_key'])
            if rb_st in ROLLBACK_STAGE_ORDER:
                candidates.append(rb_st)

    if (
        raw_status in ('مرحلة التصميم', 'تصميم')
        and not raw_part_stages
        and not has_any_prod_record
        and (not candidates or all(c == 'design' for c in candidates))
    ):
        return 'design'

    status_stage = STATUS_TO_ROLLBACK_STAGE.get(raw_status)
    if status_stage:
        candidates.append(status_stage)

    parts = get_model_parts(model)
    for part in parts:
        st = raw_part_stages.get(part)
        if st in ROLLBACK_STAGE_ORDER:
            candidates.append(st)

    # ترقية حسب السجلات الفعلية الموجودة لو كانت متقدمة عن الحالة المخزنة
    if dozen_run is not None:
        if dozen_run.completed_at is not None:
            candidates.append('completed')
        else:
            candidates.append('dest')
    elif has_fg_received:
        candidates.append('completed')

    if model.assembly_stage_records.filter(stage='dest', actual_exit_date__isnull=False).exists():
        candidates.append('completed')
    elif model.assembly_stage_records.filter(stage='packaging', actual_exit_date__isnull=False).exists():
        candidates.append('dest')
    elif model.assembly_stage_records.filter(stage='ironing', actual_exit_date__isnull=False).exists():
        candidates.append('packaging')
    elif model.assembly_stage_records.filter(stage='ironing').exists() or model.finishing_records.filter(actual_exit_date__isnull=False).exists():
        candidates.append('ironing')
    elif model.finishing_records.exists():
        candidates.append('finishing')

    if not candidates:
        return 'design'
    return max(candidates, key=_stage_idx)


def _estimate_fabric_refunds(model: ModelItem) -> list:
    """حساب القماش الصافي المنصرف للموديل (deduct - add - defect) القابل للاسترداد بدقة 0.001 عند الرجوع للتصميم."""
    model_code = (model.model_code or '').strip()
    txn_filter = Q(model=model)
    if model_code:
        txn_filter = txn_filter | Q(model__isnull=True, model_code_ref__iexact=model_code)

    q3 = Decimal('0.001')
    fabric_net = defaultdict(lambda: Decimal('0.000'))
    for txn in FabricTransaction.objects.filter(txn_filter).values('color_id', 'operation', 'amount'):
        cid = txn['color_id']
        if cid is None:
            continue
        amt = Decimal(str(txn['amount'] or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        if txn['operation'] == 'deduct':
            fabric_net[cid] += amt
        elif txn['operation'] in ('add', 'defect'):
            fabric_net[cid] -= amt

    results = []
    for cid, raw_net in fabric_net.items():
        net_dec = raw_net.quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        col = FabricColor.objects.select_related('fabric').filter(pk=cid).first()
        if not col:
            continue
        results.append({
            'color_pk': col.pk,
            'color_id': get_ext_id(col),
            'color_code': col.color_code or '',
            'color_name': col.color_name or '',
            'fabric_name': col.fabric.name if col.fabric else '',
            'quantity': float(net_dec),
            'unit': col.fabric.unit if col.fabric else '',
        })
    return results


def _estimate_accessory_refunds(model: ModelItem) -> list:
    """حساب الإكسسوارات الصافية المنصرفة للموديل (deduct - add) القابلة للاسترداد بدقة 0.001 عند الرجوع للتصميم."""
    model_code = (model.model_code or '').strip()
    txn_filter = Q(model=model)
    if model_code:
        txn_filter = txn_filter | Q(model__isnull=True, model_code_ref__iexact=model_code)

    q3 = Decimal('0.001')
    acc_net = defaultdict(lambda: Decimal('0.000'))
    for txn in AccessoryTransaction.objects.filter(txn_filter).values('accessory_id', 'operation', 'amount'):
        aid = txn['accessory_id']
        if aid is None:
            continue
        amt = Decimal(str(txn['amount'] or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        if txn['operation'] == 'deduct':
            acc_net[aid] += amt
        elif txn['operation'] == 'add':
            acc_net[aid] -= amt

    results = []
    for aid, raw_net in acc_net.items():
        net_dec = raw_net.quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        item = Accessory.objects.filter(pk=aid).first()
        if not item:
            continue
        results.append({
            'accessory_pk': item.pk,
            'accessory_id': get_ext_id(item),
            'accessory_code': item.code or '',
            'accessory_name': item.name or '',
            'quantity': float(net_dec),
            'unit': item.unit or 'قطعة',
        })
    return results


def _estimate_packaging_refunds(model: ModelItem) -> list:
    """حساب خامات التشغيل/التغليف الصافية المنصرفة للموديل القابلة للاسترداد بدقة 0.001."""
    model_code = (model.model_code or '').strip()
    txn_filter = Q(model=model)
    if model_code:
        txn_filter = txn_filter | Q(model__isnull=True, model_code_ref__iexact=model_code)

    q3 = Decimal('0.001')
    pack_net = defaultdict(lambda: Decimal('0.000'))
    for txn in PackagingMaterialTransaction.objects.filter(txn_filter).values('size_rule_id', 'operation', 'amount'):
        sr_id = txn['size_rule_id']
        if sr_id is None:
            continue
        amt = Decimal(str(txn['amount'] or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        if txn['operation'] == 'deduct':
            pack_net[sr_id] += amt
        elif txn['operation'] == 'add':
            pack_net[sr_id] -= amt

    results = []
    for sr_id, raw_net in pack_net.items():
        net_dec = raw_net.quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        sr = PackagingMaterialSizeRule.objects.select_related('rule').filter(pk=sr_id).first()
        if not sr:
            continue
        results.append({
            'size_rule_pk': sr.pk,
            'material_name': (sr.rule.name or sr.rule.label) if sr.rule else '',
            'size_label': sr.size_group_name or '',
            'quantity': float(net_dec),
            'unit': sr.rule.unit if sr.rule else '',
        })
    return results


def _collect_impact_querysets(model: ModelItem, target_stage: str) -> dict:
    """تحديد كل مجموعات السجلات التي سيتم التراجع عنها عند العودة إلى `target_stage`."""
    t_idx = _stage_idx(target_stage)

    cutting_qs = model.cutting_records.prefetch_related('color_layers').all() if t_idx < _stage_idx('cutting') else CuttingRecord.objects.none()
    dispositions_qs = (
        CuttingFabricDisposition.objects.select_related('fabric_color', 'fabric_color__fabric').filter(model=model)
        if t_idx < _stage_idx('cutting')
        else CuttingFabricDisposition.objects.none()
    )

    qc_stages_to_delete = []
    if t_idx < _stage_idx('qc_before_print'):
        qc_stages_to_delete.append('before_print')
    if t_idx < _stage_idx('qc_after_print'):
        qc_stages_to_delete.append('after_print')
    if t_idx < _stage_idx('qc_after_sewing'):
        qc_stages_to_delete.append('after_sewing')
    qc_qs = model.qc_records.filter(stage__in=qc_stages_to_delete) if qc_stages_to_delete else QCRecord.objects.none()

    print_qs = model.dispatches.all() if t_idx <= _stage_idx('printing') else PrintDispatch.objects.none()
    sewing_qs = model.sewing_dispatches.all() if t_idx <= _stage_idx('sewing') else SewingDispatch.objects.none()
    finishing_qs = model.finishing_records.all() if t_idx <= _stage_idx('finishing') else FinishingRecord.objects.none()
    packaging_req_qs = PackagingRequirement.objects.filter(model=model) if t_idx <= _stage_idx('finishing') else PackagingRequirement.objects.none()

    asm_stages_to_delete = []
    if t_idx <= _stage_idx('ironing'):
        asm_stages_to_delete.append('ironing')
    if t_idx <= _stage_idx('packaging'):
        asm_stages_to_delete.append('packaging')
    if t_idx <= _stage_idx('dest'):
        asm_stages_to_delete.append('dest')
    assembly_qs = model.assembly_stage_records.filter(stage__in=asm_stages_to_delete) if asm_stages_to_delete else AssemblyStageRecord.objects.none()

    dozen_runs_qs = (
        DozenProductionRun.objects.prefetch_related('logs').filter(model=model)
        if t_idx <= _stage_idx('dest')
        else DozenProductionRun.objects.none()
    )

    eval_stages_to_delete = []
    if t_idx <= _stage_idx('printing'):
        eval_stages_to_delete.append('printing')
    if t_idx <= _stage_idx('sewing'):
        eval_stages_to_delete.append('sewing')
    if t_idx <= _stage_idx('finishing'):
        eval_stages_to_delete.append('finishing')
    if t_idx <= _stage_idx('ironing'):
        eval_stages_to_delete.append('ironing')
    if t_idx <= _stage_idx('packaging'):
        eval_stages_to_delete.append('packaging')
    if t_idx <= _stage_idx('dest'):
        eval_stages_to_delete.append('dest')
    eval_qs = WorkshopEvaluation.objects.filter(model=model, stage__in=eval_stages_to_delete) if eval_stages_to_delete else WorkshopEvaluation.objects.none()

    return {
        'cutting_records': cutting_qs,
        'fabric_dispositions': dispositions_qs,
        'qc_records': qc_qs,
        'qc_stages': qc_stages_to_delete,
        'print_dispatches': print_qs,
        'sewing_dispatches': sewing_qs,
        'finishing_records': finishing_qs,
        'assembly_stage_records': assembly_qs,
        'assembly_stages': asm_stages_to_delete,
        'dozen_runs': dozen_runs_qs,
        'packaging_requirements': packaging_req_qs,
        'workshop_evaluations': eval_qs,
        'will_refund_fabric': t_idx < _stage_idx('cutting'),
        'will_refund_accessories': t_idx < _stage_idx('cutting'),
        'will_refund_packaging_materials': t_idx <= _stage_idx('packaging'),
        'will_reverse_finished_goods': t_idx <= _stage_idx('dest'),
    }


def _summarize_impact_from_dict(model: ModelItem, impact: dict) -> dict:
    cutting_cnt = impact['cutting_records'].count()
    dispositions_qs = impact.get('fabric_dispositions')
    dispositions_cnt = dispositions_qs.count() if dispositions_qs is not None else 0
    qc_before_cnt = impact['qc_records'].filter(stage='before_print').count()
    qc_after_print_cnt = impact['qc_records'].filter(stage='after_print').count()
    qc_after_sewing_cnt = impact['qc_records'].filter(stage='after_sewing').count()
    print_cnt = impact['print_dispatches'].count()
    sewing_cnt = impact['sewing_dispatches'].count()
    finishing_cnt = impact['finishing_records'].count()
    assembly_cnt = impact['assembly_stage_records'].count()
    dozen_runs_qs = impact.get('dozen_runs')
    dozen_runs_cnt = dozen_runs_qs.count() if dozen_runs_qs is not None else 0
    dozen_logs_cnt = (
        DozenProductionLog.objects.filter(run__in=dozen_runs_qs).count()
        if dozen_runs_cnt
        else 0
    )
    pack_req_cnt = impact['packaging_requirements'].count()
    eval_cnt = impact['workshop_evaluations'].count()

    fabric_refunds = _estimate_fabric_refunds(model) if impact['will_refund_fabric'] else []
    accessory_refunds = _estimate_accessory_refunds(model) if impact.get('will_refund_accessories') else []
    pack_refunds = _estimate_packaging_refunds(model) if impact['will_refund_packaging_materials'] else []

    total_records = (
        cutting_cnt + dispositions_cnt + qc_before_cnt + qc_after_print_cnt + qc_after_sewing_cnt
        + print_cnt + sewing_cnt + finishing_cnt + assembly_cnt + dozen_runs_cnt + pack_req_cnt + eval_cnt
    )
    items = []
    if cutting_cnt:
        items.append({'key': 'cutting_records', 'label': 'سجلات القص والفرشات', 'count': cutting_cnt})
    if dispositions_cnt:
        items.append({'key': 'fabric_dispositions', 'label': 'إقفالات متبقي قماش القص', 'count': dispositions_cnt})
    if qc_before_cnt:
        items.append({'key': 'qc_before_print', 'label': 'سجلات العد قبل الطباعة', 'count': qc_before_cnt})
    if print_cnt:
        items.append({'key': 'print_dispatches', 'label': 'إرساليات المطابع والتطريز', 'count': print_cnt})
    if qc_after_print_cnt:
        items.append({'key': 'qc_after_print', 'label': 'سجلات العد بعد الطباعة', 'count': qc_after_print_cnt})
    if sewing_cnt:
        items.append({'key': 'sewing_dispatches', 'label': 'إرساليات ورش المكن', 'count': sewing_cnt})
    if qc_after_sewing_cnt:
        items.append({'key': 'qc_after_sewing', 'label': 'سجلات العد بعد المكن', 'count': qc_after_sewing_cnt})
    if finishing_cnt:
        items.append({'key': 'finishing_records', 'label': 'سجلات التشطيب', 'count': finishing_cnt})
    if assembly_cnt:
        items.append({'key': 'assembly_stage_records', 'label': 'سجلات الأسمبلي (مكواة / تعبئة / دَست)', 'count': assembly_cnt})
    if dozen_runs_cnt:
        items.append({'key': 'dozen_runs', 'label': 'تشغيلات ودفعات الدَست', 'count': dozen_runs_cnt})
    if pack_req_cnt:
        items.append({'key': 'packaging_requirements', 'label': 'متطلبات التغليف', 'count': pack_req_cnt})
    if eval_cnt:
        items.append({'key': 'workshop_evaluations', 'label': 'تقييمات الورش', 'count': eval_cnt})

    return {
        'total_records': total_records,
        'items': items,
        'counts': {
            'cutting_records': cutting_cnt,
            'fabric_dispositions': dispositions_cnt,
            'qc_before_print': qc_before_cnt,
            'print_dispatches': print_cnt,
            'qc_after_print': qc_after_print_cnt,
            'sewing_dispatches': sewing_cnt,
            'qc_after_sewing': qc_after_sewing_cnt,
            'finishing_records': finishing_cnt,
            'assembly_stage_records': assembly_cnt,
            'dozen_runs': dozen_runs_cnt,
            'dozen_logs': dozen_logs_cnt,
            'packaging_requirements': pack_req_cnt,
            'workshop_evaluations': eval_cnt,
        },
        'fabric_refunds': fabric_refunds,
        'accessory_refunds': accessory_refunds,
        'packaging_material_refunds': pack_refunds,
    }


def _summarize_impact(model: ModelItem, target_stage: str) -> dict:
    impact = _collect_impact_querysets(model, target_stage)
    return _summarize_impact_from_dict(model, impact)


def _check_custom_piece_rollback_lock(
    model: ModelItem,
    piece,
    steps: list,
    target_step_index: int,
    *,
    group_name: str = '',
) -> str:
    """
    يتحقق من أمان التراجع لقطعة منفردة في خط السير الديناميكي واحترام أقفال المراحل اللاحقة
    (مثل دمج المجموعة في المكن أو دخول التشطيب/الدَست أو القص المشترك للمجموعة).
    """
    prev_idx = int(piece.current_step_index or 1)
    target_idx = int(target_step_index)
    target_step = next((s for s in steps if int(s.step_index) == target_idx), None)
    if target_step is None or target_idx >= prev_idx:
        return 'الخطوة المستهدفة غير سابقة للخطوة الحالية للقطعة.'

    sewing_step = next((s for s in steps if s.stage_key == 'sewing'), None)
    sewing_step_idx = int(sewing_step.step_index) if sewing_step is not None else None

    # 1) فحص دخول مراحل ما بعد المكن (التشطيب / المكواة / التعبئة / الدَست)
    has_post_sewing = (
        model.finishing_records.exists()
        or model.assembly_stage_records.exists()
    )
    if has_post_sewing and sewing_step_idx is not None and prev_idx > sewing_step_idx and target_idx <= sewing_step_idx:
        return (
            f'لا يمكن التراجع بالقطعة «{piece.name}» لأن الموديل دخل بالفعل مراحل ما بعد المكن '
            f'(التشطيب / المكواة / التعبئة / الدَست). يرجى التراجع عن مراحل ما بعد المكن أولاً.'
        )

    # 2) فحص دمج المجموعة في إرسالية مكن (خياطة) حالية أو مكتملة
    if piece.group_id:
        has_group_sewing = SewingDispatch.objects.filter(
            model=model,
            routing_group_id=piece.group_id,
        ).exists()
        if has_group_sewing and (
            sewing_step_idx is None
            or target_idx < sewing_step_idx
            or prev_idx > sewing_step_idx
        ):
            grp_label = group_name or f'المجموعة #{piece.group_id}'
            return (
                f'لا يمكن التراجع بالقطعة «{piece.name}» لأن مجموعتها «{grp_label}» '
                f'مرتبطة بالفعل بإرسالية مكن (خياطة) نشطة أو مكتملة. يرجى التراجع عن مرحلة المكن أولاً.'
            )
    else:
        has_completed_piece_sewing = SewingDispatch.objects.filter(
            model=model,
            routing_piece_id=piece.pk,
            routing_group__isnull=True,
            status='تم الاستلام',
        ).exists()
        if has_completed_piece_sewing and sewing_step_idx is not None and target_idx < sewing_step_idx:
            return (
                f'لا يمكن التراجع بالقطعة «{piece.name}» إلى ما قبل المكن لأن إرسالية المكن الخاصة بها '
                f'مكتملة بالفعل. يرجى التراجع عن مرحلة المكن أولاً.'
            )

    # 3) حماية فرشة القص المشتركة واستهلاك القماش عند محاولة الرجوع للتصميم لقطعة واحدة
    if target_step.stage_key == 'design' and model.cutting_records.exists():
        return (
            f'لا يمكن التراجع بالقطعة «{piece.name}» وحدها إلى التصميم مع وجود فرشات قص واستهلاك قماش مسجّل. '
            f'استخدم «الموديل بالكامل» للرجوع إلى التصميم واسترداد القماش بأمان.'
        )

    return ''


def _collect_custom_piece_impact_querysets(model: ModelItem, piece, steps: list, target_step_index: int) -> dict:
    """تحديد السجلات الخاصة بقطعة خط سير محددة فقط والتي سيتم مسحها عند الرجوع إلى target_step_index."""
    from .services_routing import ROUTING_KEY_TO_QC_STAGE

    target_idx = int(target_step_index)
    affected_steps = [s for s in steps if int(s.step_index) >= target_idx]

    affected_print_cycles = sorted({
        int(s.cycle_number or 1) for s in affected_steps if s.stage_key == 'printing'
    })
    qc_stage_cycle_pairs = {
        (ROUTING_KEY_TO_QC_STAGE[s.stage_key], int(s.cycle_number or 1))
        for s in affected_steps
        if s.stage_key in ROUTING_KEY_TO_QC_STAGE
    }

    qc_filter = Q(routing_step_index__gte=target_idx)
    for qc_st, cyc in qc_stage_cycle_pairs:
        qc_filter |= Q(routing_step_index__isnull=True, stage=qc_st, cycle_number=cyc)
    qc_qs = model.qc_records.filter(routing_piece_id=piece.pk).filter(qc_filter)

    print_filter = Q(routing_step_index__gte=target_idx)
    if affected_print_cycles:
        print_filter |= Q(routing_step_index__isnull=True, cycle_number__in=affected_print_cycles)
    print_qs = model.dispatches.filter(routing_piece_id=piece.pk).filter(print_filter)

    sewing_step = next((s for s in steps if s.stage_key == 'sewing'), None)
    if (
        piece.group_id is None
        and sewing_step is not None
        and target_idx <= int(sewing_step.step_index)
    ):
        sewing_qs = model.sewing_dispatches.filter(
            routing_piece_id=piece.pk,
            routing_group__isnull=True,
        ).exclude(status='تم الاستلام')
    else:
        sewing_qs = SewingDispatch.objects.none()

    return {
        'cutting_records': CuttingRecord.objects.none(),
        'fabric_dispositions': CuttingFabricDisposition.objects.none(),
        'qc_records': qc_qs,
        'qc_stages': list({pair[0] for pair in qc_stage_cycle_pairs}),
        'print_dispatches': print_qs,
        'sewing_dispatches': sewing_qs,
        'finishing_records': FinishingRecord.objects.none(),
        'assembly_stage_records': AssemblyStageRecord.objects.none(),
        'assembly_stages': [],
        'dozen_runs': DozenProductionRun.objects.none(),
        'packaging_requirements': PackagingRequirement.objects.none(),
        'workshop_evaluations': WorkshopEvaluation.objects.none(),
        'will_refund_fabric': False,
        'will_refund_accessories': False,
        'will_refund_packaging_materials': False,
        'will_reverse_finished_goods': False,
    }


def _check_legacy_part_rollback_lock(model: ModelItem, part_key: str, target_stage: str) -> str:
    """التحقق من أمان التراجع لجزء محدد في الموديلات التقليدية (تيشرت / بنطلون / جاكيت)."""
    t_idx = _stage_idx(target_stage)
    if (
        model.assembly_stage_records.filter(stage__in=['packaging', 'dest']).exists()
        and t_idx <= _stage_idx('packaging')
    ):
        return (
            'لا يمكن التراجع بقطعة واحدة لأن الموديل دخل بالفعل مرحلة التعبئة أو الدَست '
            '(مرحلة مجمّعة لكامل الموديل). يرجى التراجع بالموديل بالكامل عن التعبئة/الدَست أولاً.'
        )
    if target_stage == 'design' and (len(get_model_parts(model)) > 1 or model.cutting_records.exists()):
        return (
            'لا يمكن التراجع بقطعة واحدة إلى التصميم لأن استهلاك القماش يُحتسب على مستوى الموديل بالكامل. '
            'استخدم «الموديل بالكامل» للرجوع إلى التصميم واسترداد القماش.'
        )
    return ''


def _collect_legacy_part_impact_querysets(model: ModelItem, part_key: str, target_stage: str) -> dict:
    """تحديد السجلات الخاصة بجزء واحد فقط (تيشرت / بنطلون / جاكيت) في الموديل التقليدي."""
    t_idx = _stage_idx(target_stage)

    qc_stages_to_delete = []
    if t_idx < _stage_idx('qc_before_print'):
        qc_stages_to_delete.append('before_print')
    if t_idx < _stage_idx('qc_after_print'):
        qc_stages_to_delete.append('after_print')
    if t_idx < _stage_idx('qc_after_sewing'):
        qc_stages_to_delete.append('after_sewing')
    qc_qs = (
        model.qc_records.filter(part_type=part_key, stage__in=qc_stages_to_delete)
        if qc_stages_to_delete
        else QCRecord.objects.none()
    )

    print_qs = (
        model.dispatches.filter(piece_type=part_key)
        if t_idx <= _stage_idx('printing')
        else PrintDispatch.objects.none()
    )
    sewing_qs = (
        model.sewing_dispatches.filter(piece_type=part_key)
        if t_idx <= _stage_idx('sewing')
        else SewingDispatch.objects.none()
    )
    finishing_qs = (
        model.finishing_records.filter(part_type=part_key)
        if t_idx <= _stage_idx('finishing')
        else FinishingRecord.objects.none()
    )
    assembly_qs = (
        model.assembly_stage_records.filter(stage='ironing', part_type=part_key)
        if t_idx <= _stage_idx('ironing')
        else AssemblyStageRecord.objects.none()
    )

    return {
        'cutting_records': CuttingRecord.objects.none(),
        'fabric_dispositions': CuttingFabricDisposition.objects.none(),
        'qc_records': qc_qs,
        'qc_stages': qc_stages_to_delete,
        'print_dispatches': print_qs,
        'sewing_dispatches': sewing_qs,
        'finishing_records': finishing_qs,
        'assembly_stage_records': assembly_qs,
        'assembly_stages': ['ironing'] if t_idx <= _stage_idx('ironing') else [],
        'dozen_runs': DozenProductionRun.objects.none(),
        'packaging_requirements': PackagingRequirement.objects.none(),
        'workshop_evaluations': WorkshopEvaluation.objects.none(),
        'will_refund_fabric': False,
        'will_refund_accessories': False,
        'will_refund_packaging_materials': False,
        'will_reverse_finished_goods': False,
    }


def _build_rollbackable_pieces_preview(model: ModelItem) -> list:
    """يبني قائمة القطع/الأجزاء المتاحة للتراجع المستقل مع خطواتها الحالية والأهداف المتاحة."""
    routing_mode = getattr(model, 'routing_mode', None) or 'legacy'
    if routing_mode == 'custom':
        from .models_production import ModelRoutingPiece
        from .services_routing import ROUTING_STAGE_LABELS, get_piece_current_step, get_piece_ordered_steps

        pieces = list(
            ModelRoutingPiece.objects.filter(model_item=model)
            .select_related('group')
            .prefetch_related('steps')
            .order_by('sort_order', 'id')
        )
        out = []
        for p in pieces:
            steps = get_piece_ordered_steps(p)
            cur_idx = int(p.current_step_index or 1)
            cur_step = get_piece_current_step(p, steps=steps)
            is_completed = cur_step is None and len(steps) > 0
            grp_name = p.group.name if p.group_id and p.group else ''
            grp_type = (p.group.garment_type or 'custom') if p.group_id and p.group else 'custom'
            effective_cur = len(steps) + 1 if is_completed else cur_idx

            prior_steps = [s for s in steps if int(s.step_index) < effective_cur]
            prior_steps.sort(key=lambda s: int(s.step_index), reverse=True)

            targets = []
            for st in prior_steps:
                t_idx = int(st.step_index)
                lock_reason = _check_custom_piece_rollback_lock(
                    model, p, steps, t_idx, group_name=grp_name
                )
                impact_qs = _collect_custom_piece_impact_querysets(model, p, steps, t_idx)
                impact_summary = _summarize_impact_from_dict(model, impact_qs)
                targets.append({
                    'target_step_index': t_idx,
                    'stage': _routing_stage_to_rollback_stage(st.stage_key),
                    'stage_key': st.stage_key,
                    'cycle_number': int(st.cycle_number or 1),
                    'label': st.label or ROUTING_STAGE_LABELS.get(st.stage_key, st.stage_key),
                    'steps_back': effective_cur - t_idx,
                    'blocked_reason': lock_reason,
                    'impact': impact_summary,
                })

            unlocked_targets = [t for t in targets if not t['blocked_reason']]
            top_blocked = targets[0]['blocked_reason'] if targets and not unlocked_targets else ''
            cur_stage_key = cur_step.stage_key if cur_step is not None else 'completed'
            cur_step_label = (
                cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                if cur_step is not None
                else 'مكتمل'
            )

            out.append({
                'scope_type': 'routing_piece',
                'piece_key': f'rp:{p.pk}',
                'routing_piece_id': p.pk,
                'part_type': None,
                'piece_name': p.name,
                'group_id': p.group_id,
                'group_name': grp_name,
                'group_garment_type': grp_type,
                'current_step_index': cur_idx,
                'steps_count': len(steps),
                'current_stage_key': cur_stage_key,
                'current_stage_label': (
                    'مكتمل الإنتاج' if is_completed else ROUTING_STAGE_LABELS.get(cur_stage_key, cur_stage_key)
                ),
                'current_step_label': cur_step_label,
                'current_cycle_number': int(cur_step.cycle_number or 1) if cur_step is not None else 1,
                'is_completed': is_completed,
                'can_rollback': bool(unlocked_targets),
                'blocked_reason': top_blocked,
                'steps': [
                    {
                        'step_index': int(s.step_index),
                        'stage_key': s.stage_key,
                        'cycle_number': int(s.cycle_number or 1),
                        'label': s.label or ROUTING_STAGE_LABELS.get(s.stage_key, s.stage_key),
                        'is_current': not is_completed and int(s.step_index) == cur_idx,
                        'is_completed': is_completed or int(s.step_index) < cur_idx,
                    }
                    for s in steps
                ],
                'available_targets': targets,
            })
        return out

    # الموديلات التقليدية (تيشرت / بنطلون / جاكيت / قطعة واحدة)
    parts = get_model_parts(model)
    raw_part_stages = model.part_stages if isinstance(model.part_stages, dict) else {}
    fallback_stage = resolve_model_current_stage(model)
    out = []
    for part_key in parts:
        part_stage = raw_part_stages.get(part_key) or fallback_stage
        if part_stage not in ROLLBACK_STAGE_ORDER:
            part_stage = fallback_stage
        cur_idx = _stage_idx(part_stage)

        targets = []
        for idx in range(cur_idx - 1, -1, -1):
            st = ROLLBACK_STAGE_ORDER[idx]
            lock_reason = _check_legacy_part_rollback_lock(model, part_key, st)
            impact_qs = _collect_legacy_part_impact_querysets(model, part_key, st)
            impact_summary = _summarize_impact_from_dict(model, impact_qs)
            targets.append({
                'target_step_index': None,
                'stage': st,
                'stage_key': st,
                'cycle_number': 1,
                'label': ROLLBACK_STAGE_LABELS.get(st, st),
                'steps_back': cur_idx - idx,
                'blocked_reason': lock_reason,
                'impact': impact_summary,
            })

        unlocked_targets = [t for t in targets if not t['blocked_reason']]
        top_blocked = targets[0]['blocked_reason'] if targets and not unlocked_targets else ''
        part_label = PART_LABELS.get(part_key, part_key)
        out.append({
            'scope_type': 'legacy_part',
            'piece_key': f'part:{part_key}',
            'routing_piece_id': None,
            'part_type': part_key,
            'piece_name': part_label,
            'group_id': None,
            'group_name': '',
            'group_garment_type': part_key,
            'current_step_index': None,
            'steps_count': None,
            'current_stage_key': part_stage,
            'current_stage_label': ROLLBACK_STAGE_LABELS.get(part_stage, part_stage),
            'current_step_label': ROLLBACK_STAGE_LABELS.get(part_stage, part_stage),
            'current_cycle_number': 1,
            'is_completed': part_stage == 'completed',
            'can_rollback': bool(unlocked_targets),
            'blocked_reason': top_blocked,
            'steps': [],
            'available_targets': targets,
        })
    return out


def _stage_record_summary(model: ModelItem, stage: str) -> dict:
    """ملخص السجلات المسجلة فعلياً في مرحلة محددة للعرض في المسار الزمني."""
    if stage == 'design':
        req_cnt = model.requirements.count()
        acc_cnt = model.accessories.count()
        return {
            'count': req_cnt + acc_cnt,
            'summary': f'{req_cnt} متطلب قماش، {acc_cnt} إكسسوار',
        }
    if stage == 'cutting':
        qs = model.cutting_records.all()
        cnt = qs.count()
        total_pcs = int(qs.filter(is_sub_cut=False).aggregate(t=Sum('pieces_count'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} فرشة ({total_pcs} قطعة مقصوصة)' if cnt else 'لا توجد فرشات مسجلة'}
    if stage == 'qc_before_print':
        qs = model.qc_records.filter(stage='before_print')
        cnt = qs.count()
        good = int(qs.aggregate(t=Sum('counted_pieces'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} سجل فرز ({good} سليم)' if cnt else 'لا توجد سجلات فرز'}
    if stage == 'printing':
        qs = model.dispatches.all()
        cnt = qs.count()
        pcs = int(qs.aggregate(t=Sum('pieces_count'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} إرسالية مطبعة ({pcs} قطعة)' if cnt else 'تم التجاوز أو لا توجد إرساليات'}
    if stage == 'qc_after_print':
        qs = model.qc_records.filter(stage='after_print')
        cnt = qs.count()
        good = int(qs.aggregate(t=Sum('counted_pieces'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} سجل فرز ({good} سليم)' if cnt else 'لا توجد سجلات فرز'}
    if stage == 'sewing':
        qs = model.sewing_dispatches.all()
        cnt = qs.count()
        pcs = int(qs.aggregate(t=Sum('pieces_count'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} إرسالية مكن ({pcs} قطعة)' if cnt else 'لا توجد إرساليات مكن'}
    if stage == 'qc_after_sewing':
        qs = model.qc_records.filter(stage='after_sewing')
        cnt = qs.count()
        good = int(qs.aggregate(t=Sum('counted_pieces'))['t'] or 0)
        return {'count': cnt, 'summary': f'{cnt} سجل فرز ({good} سليم)' if cnt else 'لا توجد سجلات فرز'}
    if stage == 'finishing':
        cnt = model.finishing_records.count()
        return {'count': cnt, 'summary': f'{cnt} سجل تشطيب' if cnt else 'لا توجد سجلات تشطيب'}
    if stage in ('ironing', 'packaging', 'dest'):
        cnt = model.assembly_stage_records.filter(stage=stage).count()
        return {'count': cnt, 'summary': f'{cnt} سجل مسجل' if cnt else 'لم يُسجّل بعد'}
    if stage == 'completed':
        return {'count': 1 if model.status in ('مخزن الإنتاج التام', 'مكتمل الإنتاج') else 0, 'summary': 'مخزن الإنتاج التام'}
    return {'count': 0, 'summary': ''}


def build_rollback_preview(model: ModelItem) -> dict:
    """معاينة شاملة قبل تنفيذ التراجع عن مرحلة موديل."""
    current_stage = resolve_model_current_stage(model)
    cur_idx = _stage_idx(current_stage)
    sales_info = _get_model_active_sales_info(model)

    timeline = []
    for idx, st in enumerate(ROLLBACK_STAGE_ORDER):
        if idx > cur_idx:
            break
        info = _stage_record_summary(model, st)
        timeline.append({
            'stage': st,
            'label': ROLLBACK_STAGE_LABELS.get(st, st),
            'order': idx,
            'is_current': idx == cur_idx,
            'records_count': info['count'],
            'summary': info['summary'],
        })

    available_targets = []
    # الترتيب من الأقرب للخلف (خطوة واحدة، خطوتين، ...) حتى التصميم
    for idx in range(cur_idx - 1, -1, -1):
        st = ROLLBACK_STAGE_ORDER[idx]
        steps_back = cur_idx - idx
        info = _stage_record_summary(model, st)
        impact_summary = _summarize_impact(model, st)
        target_blocked = sales_info['blocked_reason'] if (sales_info['has_active_sales'] and st != 'completed') else ''
        available_targets.append({
            'stage': st,
            'label': ROLLBACK_STAGE_LABELS.get(st, st),
            'steps_back': steps_back,
            'existing_records_count': info['count'],
            'existing_summary': info['summary'],
            'blocked_reason': target_blocked,
            'impact': impact_summary,
        })

    rollbackable_pieces = _build_rollbackable_pieces_preview(model)

    return {
        'model_id': get_ext_id(model),
        'model_code': model.model_code,
        'model_type': model.model_type or '',
        'image': model.image or '',
        'routing_mode': getattr(model, 'routing_mode', None) or 'legacy',
        'routing_pieces': _snapshot_custom_routing_pieces(model),
        'supports_piece_rollback': len(rollbackable_pieces) > 0,
        'rollbackable_pieces': rollbackable_pieces,
        'has_active_sales': sales_info['has_active_sales'],
        'sold_pieces_count': sales_info['sold_pieces_count'],
        'current_status': model.status,
        'current_stage': current_stage,
        'current_stage_label': ROLLBACK_STAGE_LABELS.get(current_stage, current_stage),
        'part_stages': model.part_stages or {},
        'timeline': timeline,
        'available_targets': available_targets,
    }


def _serialize_model_records_snapshot(model: ModelItem, impact: dict) -> dict:
    """بناء نسخة JSON كاملة ومقروءة لكل السجلات التي سيتم مسحها."""
    cutting_list = []
    for rec in impact['cutting_records']:
        layers = [
            {
                'id': get_ext_id(layer),
                'color_name': layer.color_name,
                'layers_count': layer.layers_count,
                'layer_weight': float(layer.layer_weight or 0),
                'pieces_count': layer.pieces_count,
                'shade_degree': layer.shade_degree or '',
            }
            for layer in rec.color_layers.all()
        ]
        cutting_list.append({
            'id': get_ext_id(rec),
            'spread_number': rec.spread_number,
            'part_type': rec.part_type,
            'is_sub_cut': bool(rec.is_sub_cut),
            'sub_cut_label': rec.sub_cut_label or '',
            'cutter_name': rec.cutter_name or '',
            'spreader_name': rec.spreader_name or '',
            'fabric_color': rec.fabric_color or '',
            'pieces_per_layer': rec.pieces_per_layer,
            'layers_count': rec.layers_count,
            'pieces_count': rec.pieces_count,
            'layer_weight': float(rec.layer_weight or 0),
            'notes': rec.notes or '',
            'created_at': rec.created_at_str or (rec.created_at.isoformat() if rec.created_at else ''),
            'color_layers': layers,
        })

    qc_list = [
        {
            'id': get_ext_id(rec),
            'stage': rec.stage,
            'part_type': rec.part_type,
            'color_name': rec.color_name or '',
            'size': rec.size or '',
            'pieces_cut': rec.pieces_cut,
            'counted_pieces': rec.counted_pieces,
            'defect_pieces': rec.defect_pieces,
            'checked_by': rec.checked_by or '',
            'notes': rec.notes or '',
            'created_at': rec.created_at_str or (rec.created_at.isoformat() if rec.created_at else ''),
        }
        for rec in impact['qc_records']
    ]

    print_list = [
        {
            'id': get_ext_id(rec),
            'print_house': rec.print_house,
            'piece_type': rec.piece_type,
            'piece_label': rec.piece_label or '',
            'print_type': rec.print_type or '',
            'print_location': rec.print_location or '',
            'pieces_count': rec.pieces_count,
            'received_pieces': rec.received_pieces,
            'cost_per_piece': float(rec.cost_per_piece or 0),
            'status': rec.status,
            'dispatched_at': rec.dispatched_at_str or str(rec.dispatch_date or ''),
            'expected_delivery_date': str(rec.expected_delivery_date or ''),
            'received_at': rec.received_at_str or str(rec.received_date or ''),
            'notes': rec.notes or '',
        }
        for rec in impact['print_dispatches']
    ]

    sewing_list = [
        {
            'id': get_ext_id(rec),
            'workshop_name': rec.workshop_name,
            'piece_type': rec.piece_type,
            'piece_label': rec.piece_label or '',
            'pieces_count': rec.pieces_count,
            'received_pieces': rec.received_pieces,
            'cost_per_piece': float(rec.cost_per_piece or 0),
            'total_cost': float(rec.total_cost or 0),
            'status': rec.status,
            'dispatched_at': rec.dispatched_at_str or str(rec.dispatched_date or ''),
            'expected_delivery_date': str(rec.expected_delivery_date or ''),
            'received_at': rec.received_at_str or str(rec.received_date or ''),
            'notes': rec.notes or '',
        }
        for rec in impact['sewing_dispatches']
    ]

    finishing_list = [
        {
            'id': get_ext_id(rec),
            'part_type': rec.part_type,
            'vendor_name': rec.vendor_name or '',
            'entry_date': str(rec.entry_date or ''),
            'expected_exit_date': str(rec.expected_exit_date or ''),
            'actual_exit_date': str(rec.actual_exit_date or ''),
            'cost_per_piece': float(rec.cost_per_piece or 0),
            'total_cost': float(rec.total_cost or 0),
            'notes': rec.notes or '',
        }
        for rec in impact['finishing_records']
    ]

    assembly_list = [
        {
            'id': get_ext_id(rec),
            'stage': rec.stage,
            'part_type': rec.part_type or '',
            'vendor_name': rec.vendor_name or '',
            'entry_date': str(rec.entry_date or ''),
            'expected_exit_date': str(rec.expected_exit_date or ''),
            'actual_exit_date': str(rec.actual_exit_date or ''),
            'cost_per_piece': float(rec.cost_per_piece or 0),
            'total_cost': float(rec.total_cost or 0),
            'completed_pieces': rec.completed_pieces,
            'shortage_pieces': rec.shortage_pieces,
            'notes': rec.notes or '',
        }
        for rec in impact['assembly_stage_records']
    ]

    pack_req_list = [
        {
            'id': get_ext_id(rec),
            'sent_to_photo_date': str(rec.sent_to_photo_date or ''),
            'received_from_photo_date': str(rec.received_from_photo_date or ''),
            'sent_to_print_cards_date': str(rec.sent_to_print_cards_date or ''),
            'received_printed_cards_date': str(rec.received_printed_cards_date or ''),
            'photography_sent_qty': rec.photography_sent_qty,
            'photography_received_qty': rec.photography_received_qty,
            'notes': rec.notes or '',
        }
        for rec in impact['packaging_requirements']
    ]

    eval_list = [
        {
            'id': get_ext_id(rec),
            'stage': rec.stage,
            'workshop_name': rec.workshop_name,
            'delivery_timeliness': rec.delivery_timeliness,
            'work_quality': rec.work_quality,
            'finishing_quality': rec.finishing_quality,
            'overall_score': float(getattr(rec, 'overall_score', 0) or 0),
            'notes': rec.notes or '',
        }
        for rec in impact['workshop_evaluations']
    ]

    dispositions_list = [
        {
            'id': str(rec.pk),
            'fabric_color_id': get_ext_id(rec.fabric_color) if rec.fabric_color_id else '',
            'color_code': rec.fabric_color.color_code if rec.fabric_color_id else '',
            'disposition_type': rec.disposition_type,
            'weight_kg': float(rec.weight_kg or 0),
            'note': rec.note or '',
            'created_by': rec.created_by or '',
            'created_at': rec.created_at.isoformat() if rec.created_at else '',
        }
        for rec in (impact.get('fabric_dispositions') or [])
    ]

    dozen_runs_list = []
    for run in (impact.get('dozen_runs') or []):
        logs = [
            {
                'id': get_ext_id(lg),
                'dozens_count': int(lg.dozens_count or 0),
                'extra_pieces': int(lg.extra_pieces or 0),
                'total_pieces': int(lg.total_pieces or 0),
                'recorded_at': lg.recorded_at.isoformat() if lg.recorded_at else '',
                'notes': lg.notes or '',
            }
            for lg in run.logs.all()
        ]
        dozen_runs_list.append({
            'id': get_ext_id(run),
            'actual_pieces': int(run.actual_pieces or 0),
            'is_temporarily_shelved': bool(run.is_temporarily_shelved),
            'completed_at': run.completed_at.isoformat() if run.completed_at else '',
            'logs': logs,
        })

    routing_pieces_before = _snapshot_custom_routing_pieces(model)

    return {
        'before_model_state': {
            'status': model.status,
            'routing_mode': getattr(model, 'routing_mode', None) or 'legacy',
            'part_stages': _jsonable(model.part_stages or {}),
            'routing_pieces': routing_pieces_before,
            'total_cut_pieces': model.total_cut_pieces,
            'cut_shirt_pieces': model.cut_shirt_pieces,
            'cut_pants_pieces': model.cut_pants_pieces,
            'cut_jacket_pieces': model.cut_jacket_pieces,
            'qc_shirt_pieces': model.qc_shirt_pieces,
            'qc_pants_pieces': model.qc_pants_pieces,
            'qc_jacket_pieces': model.qc_jacket_pieces,
            'count_before_print': model.count_before_print,
            'count_after_print': model.count_after_print,
            'count_after_sewing': model.count_after_sewing,
            'print_house': model.print_house or '',
            'sewing_workshop': model.sewing_workshop or '',
        },
        'routing_pieces_before': routing_pieces_before,
        'counts_summary': {
            'cutting_records': len(cutting_list),
            'fabric_dispositions': len(dispositions_list),
            'qc_records': len(qc_list),
            'print_dispatches': len(print_list),
            'sewing_dispatches': len(sewing_list),
            'finishing_records': len(finishing_list),
            'assembly_stage_records': len(assembly_list),
            'dozen_runs': len(dozen_runs_list),
            'packaging_requirements': len(pack_req_list),
            'workshop_evaluations': len(eval_list),
        },
        'cutting_records': cutting_list,
        'fabric_dispositions': dispositions_list,
        'qc_records': qc_list,
        'print_dispatches': print_list,
        'sewing_dispatches': sewing_list,
        'finishing_records': finishing_list,
        'assembly_stage_records': assembly_list,
        'dozen_runs': dozen_runs_list,
        'packaging_requirements': pack_req_list,
        'workshop_evaluations': eval_list,
    }


def _refund_fabric_for_rollback(model: ModelItem, performed_by: str) -> list:
    """عكس استهلاك القماش المخصوم بأمان (Idempotent) بدقة Decimal('0.001') عند التراجع عن القص إلى التصميم."""
    now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
    note = f"استرداد تلقائي للقماش بسبب التراجع عن القص للموديل {model.model_code}"
    if performed_by:
        note += f" بواسطة {performed_by}"

    q3 = Decimal('0.001')
    estimates = _estimate_fabric_refunds(model)
    refunded = []
    for item in sorted(estimates, key=lambda r: r['color_pk']):
        net_dec = Decimal(str(item['quantity'])).quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        col = (
            FabricColor.objects.select_for_update(of=('self',))
            .select_related('fabric')
            .filter(pk=item['color_pk'])
            .first()
        )
        if not col:
            continue
        cur_dec = Decimal(str(col.quantity or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        col.quantity = float((cur_dec + net_dec).quantize(q3, rounding=ROUND_HALF_UP))
        col.save(update_fields=['quantity'])

        FabricTransaction.objects.create(
            color=col,
            fabric=col.fabric,
            model=model,
            model_code_ref=model.model_code,
            notes=note,
            operation='add',
            amount=float(net_dec),
            timestamp=now_str,
            unit_price_snapshot=col.price_per_unit or 0,
            supplier=_resolve_refund_supplier(col.fabric),
        )
        refunded.append({
            'color_id': item['color_id'],
            'color_code': item['color_code'],
            'color_name': item['color_name'],
            'fabric_name': item['fabric_name'],
            'quantity': float(net_dec),
            'unit': item['unit'],
        })
    return refunded


def _refund_accessories_for_rollback(model: ModelItem, performed_by: str) -> list:
    """عكس استهلاك الإكسسوارات المصروفة فعلياً بأمان (Idempotent) بدقة Decimal('0.001') وإعادة حالة الصرف عند الرجوع للتصميم."""
    now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
    note = f"استرداد تلقائي للإكسسوارات بسبب التراجع إلى التصميم للموديل {model.model_code}"
    if performed_by:
        note += f" بواسطة {performed_by}"

    q3 = Decimal('0.001')
    estimates = _estimate_accessory_refunds(model)
    refunded = []
    for item in sorted(estimates, key=lambda r: r['accessory_pk']):
        net_dec = Decimal(str(item['quantity'])).quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        acc = Accessory.objects.select_for_update(of=('self',)).filter(pk=item['accessory_pk']).first()
        if not acc:
            continue
        cur_dec = Decimal(str(acc.current_stock or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        acc.current_stock = (cur_dec + net_dec).quantize(q3, rounding=ROUND_HALF_UP)
        acc.save(update_fields=['current_stock'])

        AccessoryTransaction.objects.create(
            accessory=acc,
            accessory_code=acc.code or '',
            accessory_name=acc.name or '',
            operation='add',
            amount=net_dec,
            model=model,
            model_code_ref=model.model_code,
            notes=note,
            timestamp=now_str,
            unit_price_snapshot=acc.price_per_unit or Decimal('0.00'),
            supplier=_resolve_refund_supplier(acc),
        )
        refunded.append({
            'accessory_id': item['accessory_id'],
            'accessory_code': item['accessory_code'],
            'accessory_name': item['accessory_name'],
            'quantity': float(net_dec),
            'unit': item['unit'],
        })

    reset_any = False
    for m_acc in (
        ModelAccessory.objects.select_for_update(of=('self',))
        .filter(model=model, is_issued=True)
        .order_by('pk')
    ):
        m_acc.is_issued = False
        m_acc.issued_quantity = Decimal('0')
        m_acc.issued_to = ''
        m_acc.issued_at = ''
        m_acc.issued_by = ''
        m_acc.save(update_fields=['is_issued', 'issued_quantity', 'issued_to', 'issued_at', 'issued_by'])
        reset_any = True

    if reset_any:
        sync_reserved_quantities()

    return refunded


def _refund_packaging_materials_for_rollback(model: ModelItem, performed_by: str) -> list:
    """عكس استهلاك خامات التغليف المنصرفة بأمان بدقة Decimal('0.001') عند التراجع لما قبل التعبئة."""
    now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
    note = f"استرداد تلقائي لخامات التغليف بسبب التراجع للموديل {model.model_code}"
    if performed_by:
        note += f" بواسطة {performed_by}"

    q3 = Decimal('0.001')
    estimates = _estimate_packaging_refunds(model)
    refunded = []
    for item in sorted(estimates, key=lambda r: r['size_rule_pk']):
        net_dec = Decimal(str(item['quantity'])).quantize(q3, rounding=ROUND_HALF_UP)
        if net_dec <= Decimal('0'):
            continue
        sr = (
            PackagingMaterialSizeRule.objects.select_for_update(of=('self',))
            .select_related('rule')
            .filter(pk=item['size_rule_pk'])
            .first()
        )
        if not sr:
            continue
        cur_dec = Decimal(str(sr.current_stock or 0)).quantize(q3, rounding=ROUND_HALF_UP)
        sr.current_stock = float((cur_dec + net_dec).quantize(q3, rounding=ROUND_HALF_UP))
        sr.save(update_fields=['current_stock', 'updated_at'])

        PackagingMaterialTransaction.objects.create(
            size_rule=sr,
            model=model,
            model_code_ref=model.model_code,
            operation='add',
            amount=float(net_dec),
            price_per_unit=sr.price_per_unit or Decimal('0.00'),
            notes=note,
            timestamp=now_str,
        )
        refunded.append({
            'material_name': item['material_name'],
            'size_label': item['size_label'],
            'quantity': float(net_dec),
            'unit': item['unit'],
        })
    return refunded


def _recompute_model_counters_after_rollback(model: ModelItem, target_stage: str):
    """إعادة ضبط حقول الحالة والعدّادات على ModelItem بدقة تامة لتطابق المرحلة المستهدفة."""
    t_idx = _stage_idx(target_stage)
    parts = get_model_parts(model)

    if t_idx < _stage_idx('cutting'):
        model.total_cut_pieces = 0
        model.cut_shirt_pieces = 0
        model.cut_pants_pieces = 0
        model.cut_jacket_pieces = 0
        model.cut_at = None
        model.cutter_name = None
        model.spreader_name = None

    if t_idx < _stage_idx('qc_before_print'):
        model.count_before_print = 0
    if t_idx < _stage_idx('qc_after_print'):
        model.count_after_print = 0
    if t_idx < _stage_idx('qc_after_sewing'):
        model.count_after_sewing = 0

    if t_idx <= _stage_idx('printing'):
        model.print_house = None
        model.print_expected_date = None
        model.print_cost_per_piece = Decimal('0.00')

    if t_idx <= _stage_idx('sewing'):
        model.sewing_workshop = None
        model.sewing_expected_date = None
        model.sewing_pieces_count = 0
        model.sewing_shirt_workshop = None
        model.sewing_shirt_expected_date = None
        model.sewing_shirt_status = 'ready'
        model.sewing_shirt_pieces = 0
        model.sewing_pants_workshop = None
        model.sewing_pants_expected_date = None
        model.sewing_pants_status = 'ready'
        model.sewing_pants_pieces = 0

    # إعادة حساب qc_*_pieces من السجلات المتبقية فقط
    remaining_qc = list(model.qc_records.all())
    if not remaining_qc:
        model.qc_shirt_pieces = 0
        model.qc_pants_pieces = 0
        model.qc_jacket_pieces = 0
    else:
        stage_rank = {'before_print': 1, 'after_print': 2, 'after_sewing': 3}
        for part_key, field_name in (
            ('shirt', 'qc_shirt_pieces'),
            ('pants', 'qc_pants_pieces'),
            ('jacket', 'qc_jacket_pieces'),
        ):
            part_recs = [r for r in remaining_qc if r.part_type == part_key]
            if not part_recs:
                setattr(model, field_name, 0)
            else:
                top_rank = max(stage_rank.get(r.stage, 0) for r in part_recs)
                total_good = sum(
                    int(r.counted_pieces or 0) for r in part_recs if stage_rank.get(r.stage, 0) == top_rank
                )
                setattr(model, field_name, total_good)

    if target_stage == 'design':
        model.part_stages = {}
        model.status = 'مرحلة التصميم'
    else:
        model.part_stages = {part: target_stage for part in parts}
        model.status = ROLLBACK_STAGE_TO_STATUS.get(target_stage, 'في القص')

    model._skip_timeline_signal = True
    model.save()


def _resolve_performed_by(profile) -> str:
    performed_by = ''
    if profile is not None:
        performed_by = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
        )
    return performed_by or 'النظام'


def _execute_custom_piece_rollback(
    model: ModelItem,
    *,
    routing_piece_id,
    target_step_index,
    target_stage: str,
    reason_clean: str,
    request,
    profile,
):
    """
    تراجع ذري لقطعة واحدة فقط (ModelRoutingPiece) في موديل خط السير الديناميكي
    دون المساس بأي قطعة أخرى (الكم / الصدر / البنطلون).
    آمن لـ PostgreSQL (select_for_update بدون nullable select_related).
    """
    from .models_production import ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep
    from .services_routing import ROUTING_STAGE_LABELS, sync_custom_model_status

    try:
        piece_pk = int(routing_piece_id)
    except (TypeError, ValueError):
        raise ValueError('معرّف القطعة المستهدفة (routing_piece_id) غير صالح.')

    performed_by = _resolve_performed_by(profile)

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        if (getattr(locked_model, 'routing_mode', None) or 'legacy') != 'custom':
            raise ValueError('التراجع عبر routing_piece_id متاح فقط للموديلات ذات خط السير الديناميكي.')

        try:
            locked_piece = ModelRoutingPiece.objects.select_for_update(of=('self',)).get(
                pk=piece_pk,
                model_item=locked_model,
            )
        except ModelRoutingPiece.DoesNotExist:
            raise ValueError('القطعة المحددة غير موجودة ضمن خط سير هذا الموديل.')

        group_name = ''
        if locked_piece.group_id:
            group_name = (
                ModelRoutingGroup.objects.filter(pk=locked_piece.group_id)
                .values_list('name', flat=True)
                .first()
                or ''
            )

        steps = list(ModelRoutingStep.objects.filter(piece_id=locked_piece.pk).order_by('step_index'))
        if not steps:
            raise ValueError(f'القطعة «{locked_piece.name}» لا تحتوي على خطوات مسجلة.')

        prev_idx = int(locked_piece.current_step_index or 1)
        cur_step = next((s for s in steps if int(s.step_index) == prev_idx), None)
        is_completed = cur_step is None and len(steps) > 0
        effective_cur = len(steps) + 1 if is_completed else prev_idx

        if target_step_index not in (None, ''):
            try:
                resolved_target_idx = int(target_step_index)
            except (TypeError, ValueError):
                raise ValueError('رقم الخطوة المستهدفة (target_step_index) غير صالح.')
        elif target_stage:
            matching_prior = [
                s for s in steps
                if int(s.step_index) < effective_cur
                and _routing_stage_to_rollback_stage(s.stage_key) == target_stage
            ]
            if not matching_prior:
                raise ValueError(
                    f'لا توجد خطوة سابقة للقطعة «{locked_piece.name}» تطابق المرحلة «{ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)}».'
                )
            resolved_target_idx = int(matching_prior[-1].step_index)
        else:
            resolved_target_idx = effective_cur - 1

        target_step = next((s for s in steps if int(s.step_index) == resolved_target_idx), None)
        if target_step is None or resolved_target_idx >= effective_cur:
            raise ValueError(
                f'لا يمكن التراجع بالقطعة «{locked_piece.name}» إلى الخطوة #{resolved_target_idx} لأنها ليست سابقة للخطوة الحالية.'
            )

        lock_reason = _check_custom_piece_rollback_lock(
            locked_model, locked_piece, steps, resolved_target_idx, group_name=group_name
        )
        if lock_reason:
            raise ValueError(lock_reason)

        impact = _collect_custom_piece_impact_querysets(
            locked_model, locked_piece, steps, resolved_target_idx
        )
        snapshot = _serialize_model_records_snapshot(locked_model, impact)

        from_stage_key = cur_step.stage_key if cur_step is not None else 'completed'
        from_stage = _routing_stage_to_rollback_stage(from_stage_key)
        to_stage = _routing_stage_to_rollback_stage(target_step.stage_key)
        from_step_label = (
            cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
            if cur_step is not None
            else 'مكتمل الإنتاج'
        )
        to_step_label = target_step.label or ROUTING_STAGE_LABELS.get(target_step.stage_key, target_step.stage_key)
        scope_label = f'{group_name} ← {locked_piece.name}' if group_name else locked_piece.name

        # مسح السجلات التشغيلية الخاصة بهذه القطعة فقط
        impact['sewing_dispatches'].delete()
        impact['print_dispatches'].delete()
        impact['qc_records'].delete()

        # إعادة ضبط خطوة هذه القطعة فقط دون المساس بأي قطعة شقيقة
        locked_piece.current_step_index = resolved_target_idx
        locked_piece.save(update_fields=['current_step_index'])

        routing_entry = {
            'piece_id': locked_piece.pk,
            'piece_name': locked_piece.name,
            'group_id': locked_piece.group_id,
            'group_name': group_name,
            'previous_step_index': prev_idx,
            'new_step_index': resolved_target_idx,
            'previous_stage_key': from_stage_key,
            'new_stage_key': target_step.stage_key,
            'new_cycle_number': int(target_step.cycle_number or 1),
            'previous_step_label': from_step_label,
            'new_step_label': to_step_label,
        }

        snapshot['scope'] = 'piece'
        snapshot['scope_type'] = 'routing_piece'
        snapshot['routing_piece_id'] = locked_piece.pk
        snapshot['piece_name'] = locked_piece.name
        snapshot['group_id'] = locked_piece.group_id
        snapshot['group_name'] = group_name
        snapshot['target_scope_label'] = scope_label
        snapshot['from_step_index'] = prev_idx
        snapshot['to_step_index'] = resolved_target_idx
        snapshot['from_step_label'] = from_step_label
        snapshot['to_step_label'] = to_step_label
        snapshot['routing_pieces_rollback'] = [routing_entry]
        snapshot['fabric_refunds'] = []
        snapshot['packaging_material_refunds'] = []

        # تحديث عدّادات الموديل وحالته الإجمالية دون المساس بالقطع الأخرى
        recompute_model_part_totals(locked_model)
        sync_custom_model_status(locked_model, save=True)

        ModelTimeline.objects.create(
            model=locked_model,
            stage=to_step_label,
            title=f'تراجع قطعة «{scope_label}» ({from_step_label} ⬅️ {to_step_label})',
            timestamp_str=timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M'),
            user=performed_by,
            notes=f'سبب التراجع: {reason_clean}',
            details={
                'scope': 'piece',
                'routing_piece_id': locked_piece.pk,
                'piece_name': locked_piece.name,
                'group_name': group_name,
                'from_stage': from_stage,
                'to_stage': to_stage,
                'from_step_index': prev_idx,
                'to_step_index': resolved_target_idx,
                'counts_summary': snapshot['counts_summary'],
                'routing_pieces_rollback': [routing_entry],
            },
        )

        rollback_log = ModelStageRollbackLog.objects.create(
            model_item=locked_model,
            model_code=locked_model.model_code,
            from_stage=from_stage,
            to_stage=to_stage,
            reason=reason_clean,
            performed_by=performed_by,
            deleted_records_snapshot=snapshot,
        )

        counts = snapshot['counts_summary']
        total_deleted = sum(counts.values())
        details_text = (
            f'تراجع قطعة «{scope_label}» في الموديل {locked_model.model_code} '
            f'من «{from_step_label}» (خطوة {prev_idx}) إلى «{to_step_label}» (خطوة {resolved_target_idx}) '
            f'— السبب: {reason_clean} (سجلات متراجع عنها: {total_deleted})'
        )
        changes_payload = [
            {'field': 'scope', 'label': 'نطاق التراجع', 'old': '—', 'new': f'قطعة: {scope_label}'},
            {
                'field': f'routing_piece_{locked_piece.pk}_step_index',
                'label': f'خطوة القطعة ({locked_piece.name})',
                'old': f'{prev_idx} ({from_step_label})',
                'new': f'{resolved_target_idx} ({to_step_label})',
            },
            {'field': 'reason', 'label': 'سبب التراجع', 'old': '—', 'new': reason_clean},
            {'field': 'deleted_counts', 'label': 'السجلات المتراجع عنها', 'old': str(total_deleted), 'new': '0'},
            {'field': 'rollback_log_id', 'label': 'معرف سجل التراجع', 'old': '—', 'new': get_ext_id(rollback_log)},
        ]
        log_action(
            request,
            section='سجل المراحل والتراجع',
            action_type='model_stage_rollback',
            target_name=locked_model.model_code,
            details=details_text,
            changes=changes_payload,
            user=profile,
            include_sudo=True,
        )
        if request is not None:
            request._audit_already_logged = True

        return rollback_log, locked_model


def _execute_legacy_part_rollback(
    model: ModelItem,
    *,
    part_type: str,
    target_stage: str,
    reason_clean: str,
    request,
    profile,
):
    """
    تراجع ذري لجزء محدد فقط (تيشرت / بنطلون / جاكيت) في الموديلات التقليدية
    دون المساس بباقي الأجزاء.
    """
    raw_part = str(part_type or '').strip()
    if not raw_part:
        raise ValueError('يرجى تحديد القطعة المستهدفة للتراجع (part_type).')
    part_key = normalize_part_key(raw_part)

    target_stage = str(target_stage or '').strip()
    if not target_stage or target_stage not in ROLLBACK_STAGE_ORDER:
        raise ValueError('المرحلة المستهدفة غير صالحة.')

    performed_by = _resolve_performed_by(profile)

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        parts = get_model_parts(locked_model)
        if part_key not in parts:
            raise ValueError(
                f'القطعة «{PART_LABELS.get(part_key, part_key)}» غير موجودة ضمن تكوين هذا الموديل.'
            )

        raw_part_stages = locked_model.part_stages if isinstance(locked_model.part_stages, dict) else {}
        model_cur_stage = resolve_model_current_stage(locked_model)
        from_stage = raw_part_stages.get(part_key) or model_cur_stage
        if from_stage not in ROLLBACK_STAGE_ORDER:
            from_stage = model_cur_stage

        if _stage_idx(target_stage) >= _stage_idx(from_stage):
            raise ValueError(
                f'لا يمكن التراجع بالقطعة «{PART_LABELS.get(part_key, part_key)}» إلى مرحلة '
                f'«{ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)}» لأنها ليست سابقة للمرحلة الحالية '
                f'«{ROLLBACK_STAGE_LABELS.get(from_stage, from_stage)}».'
            )

        lock_reason = _check_legacy_part_rollback_lock(locked_model, part_key, target_stage)
        if lock_reason:
            raise ValueError(lock_reason)

        impact = _collect_legacy_part_impact_querysets(locked_model, part_key, target_stage)
        snapshot = _serialize_model_records_snapshot(locked_model, impact)

        part_label = PART_LABELS.get(part_key, part_key)
        from_label = ROLLBACK_STAGE_LABELS.get(from_stage, from_stage)
        to_label = ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)

        # مسح سجلات هذا الجزء فقط دون المساس بالأجزاء الأخرى
        impact['assembly_stage_records'].delete()
        impact['finishing_records'].delete()
        impact['sewing_dispatches'].delete()
        impact['print_dispatches'].delete()
        impact['qc_records'].delete()

        # تحديث part_stages لهذا الجزء فقط والحفاظ على مراحل الأجزاء الأخرى
        updated_part_stages = {
            p: (raw_part_stages.get(p) if raw_part_stages.get(p) in ROLLBACK_STAGE_ORDER else model_cur_stage)
            for p in parts
        }
        updated_part_stages[part_key] = target_stage
        locked_model.part_stages = updated_part_stages

        t_idx = _stage_idx(target_stage)
        if t_idx <= _stage_idx('sewing'):
            if part_key == 'shirt':
                locked_model.sewing_shirt_workshop = None
                locked_model.sewing_shirt_expected_date = None
                locked_model.sewing_shirt_status = 'ready'
                locked_model.sewing_shirt_pieces = 0
            elif part_key == 'pants':
                locked_model.sewing_pants_workshop = None
                locked_model.sewing_pants_expected_date = None
                locked_model.sewing_pants_status = 'ready'
                locked_model.sewing_pants_pieces = 0

        earliest_stage = min(updated_part_stages.values(), key=_stage_idx)
        locked_model.status = ROLLBACK_STAGE_TO_STATUS.get(earliest_stage, locked_model.status)
        locked_model._skip_timeline_signal = True
        locked_model.save()
        recompute_model_part_totals(locked_model)

        snapshot['scope'] = 'piece'
        snapshot['scope_type'] = 'legacy_part'
        snapshot['part_type'] = part_key
        snapshot['piece_name'] = part_label
        snapshot['target_scope_label'] = part_label
        snapshot['from_step_label'] = from_label
        snapshot['to_step_label'] = to_label
        snapshot['fabric_refunds'] = []
        snapshot['packaging_material_refunds'] = []

        ModelTimeline.objects.create(
            model=locked_model,
            stage=to_label,
            title=f'تراجع قطعة «{part_label}» ({from_label} ⬅️ {to_label})',
            timestamp_str=timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M'),
            user=performed_by,
            notes=f'سبب التراجع: {reason_clean}',
            details={
                'scope': 'piece',
                'part_type': part_key,
                'piece_name': part_label,
                'from_stage': from_stage,
                'to_stage': target_stage,
                'counts_summary': snapshot['counts_summary'],
            },
        )

        rollback_log = ModelStageRollbackLog.objects.create(
            model_item=locked_model,
            model_code=locked_model.model_code,
            from_stage=from_stage,
            to_stage=target_stage,
            reason=reason_clean,
            performed_by=performed_by,
            deleted_records_snapshot=snapshot,
        )

        counts = snapshot['counts_summary']
        total_deleted = sum(counts.values())
        details_text = (
            f'تراجع قطعة «{part_label}» في الموديل {locked_model.model_code} '
            f'من «{from_label}» إلى «{to_label}» '
            f'— السبب: {reason_clean} (سجلات متراجع عنها: {total_deleted})'
        )
        changes_payload = [
            {'field': 'scope', 'label': 'نطاق التراجع', 'old': '—', 'new': f'قطعة: {part_label}'},
            {'field': f'part_stage_{part_key}', 'label': f'مرحلة ({part_label})', 'old': from_label, 'new': to_label},
            {'field': 'reason', 'label': 'سبب التراجع', 'old': '—', 'new': reason_clean},
            {'field': 'deleted_counts', 'label': 'السجلات المتراجع عنها', 'old': str(total_deleted), 'new': '0'},
            {'field': 'rollback_log_id', 'label': 'معرف سجل التراجع', 'old': '—', 'new': get_ext_id(rollback_log)},
        ]
        log_action(
            request,
            section='سجل المراحل والتراجع',
            action_type='model_stage_rollback',
            target_name=locked_model.model_code,
            details=details_text,
            changes=changes_payload,
            user=profile,
            include_sudo=True,
        )
        if request is not None:
            request._audit_already_logged = True

        return rollback_log, locked_model


def execute_model_stage_rollback(
    model: ModelItem,
    target_stage: str,
    reason: str,
    request,
    profile,
    *,
    scope: str = 'model',
    routing_piece_id=None,
    part_type=None,
    target_step_index=None,
):
    """
    تنفيذ تراجع ذري آمن (Ctrl+Z) للموديل بالكامل (`scope='model'`) أو لقطعة/جزء محدد (`scope='piece'`).

    يرجع `(rollback_log, updated_model)` أو يرفع `ValueError` عند عدم صلاحية المرحلة/السبب/القطعة.
    """
    reason_clean = str(reason or '').strip()
    if not reason_clean:
        raise ValueError('سبب التراجع إجباري ويجب توضيحه.')

    normalized_scope = str(scope or 'model').strip().lower()
    if normalized_scope not in ('model', 'piece'):
        raise ValueError('نطاق التراجع (scope) يجب أن يكون "model" أو "piece".')

    target_stage = str(target_stage or '').strip()

    if normalized_scope == 'piece':
        if routing_piece_id not in (None, ''):
            return _execute_custom_piece_rollback(
                model,
                routing_piece_id=routing_piece_id,
                target_step_index=target_step_index,
                target_stage=target_stage,
                reason_clean=reason_clean,
                request=request,
                profile=profile,
            )
        if part_type not in (None, ''):
            return _execute_legacy_part_rollback(
                model,
                part_type=str(part_type),
                target_stage=target_stage,
                reason_clean=reason_clean,
                request=request,
                profile=profile,
            )
        raise ValueError('عند اختيار التراجع لقطعة محددة يجب تحديد routing_piece_id أو part_type.')

    if not target_stage or target_stage not in ROLLBACK_STAGE_ORDER:
        raise ValueError('المرحلة المستهدفة غير صالحة.')

    performed_by = _resolve_performed_by(profile)

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        from_stage = resolve_model_current_stage(locked_model)
        from_idx = _stage_idx(from_stage)
        target_idx = _stage_idx(target_stage)

        if target_idx >= from_idx:
            raise ValueError(
                f'لا يمكن التراجع إلى مرحلة «{ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)}» '
                f'لأنها ليست سابقة للمرحلة الحالية «{ROLLBACK_STAGE_LABELS.get(from_stage, from_stage)}».'
            )

        # حماية صارمة: منع التراجع لموديل تم بيع قطع منه على فواتير نشطة
        if target_stage != 'completed':
            sales_info = _get_model_active_sales_info(locked_model)
            if sales_info['has_active_sales']:
                raise ValueError(sales_info['blocked_reason'])

        impact = _collect_impact_querysets(locked_model, target_stage)
        snapshot = _serialize_model_records_snapshot(locked_model, impact)
        snapshot['scope'] = 'model'
        snapshot['target_scope_label'] = 'الموديل بالكامل'

        # عكس استهلاك القماش والإكسسوارات وخامات التغليف بأمان قبل حذف السجلات
        fabric_refunds = []
        if impact['will_refund_fabric']:
            fabric_refunds = _refund_fabric_for_rollback(locked_model, performed_by)
        accessory_refunds = []
        if impact.get('will_refund_accessories'):
            accessory_refunds = _refund_accessories_for_rollback(locked_model, performed_by)
        packaging_refunds = []
        if impact['will_refund_packaging_materials']:
            packaging_refunds = _refund_packaging_materials_for_rollback(locked_model, performed_by)

        # عكس ذري لـ DozenProductionRun و FinishedGoodsStock عند التراجع لـ dest أو ما قبلها
        finished_goods_reversal = None
        if impact.get('will_reverse_finished_goods'):
            fg = FinishedGoodsStock.objects.select_for_update(of=('self',)).filter(model=locked_model).first()
            d_run = DozenProductionRun.objects.select_for_update(of=('self',)).filter(model=locked_model).first()
            if fg is not None and int(fg.total_sold_pieces or 0) > 0:
                raise ValueError(_get_model_active_sales_info(locked_model)['blocked_reason'])
            logged_pieces = 0
            if d_run is not None:
                logged_pieces = int(
                    DozenProductionLog.objects.filter(run=d_run).aggregate(t=Sum('total_pieces'))['t'] or 0
                )
            if fg is not None:
                old_received = int(fg.total_received_pieces or 0)
                new_received = max(0, old_received - logged_pieces) if logged_pieces > 0 else 0
                if old_received != new_received:
                    fg.total_received_pieces = new_received
                    fg.save(update_fields=['total_received_pieces', 'updated_at'])
                finished_goods_reversal = {
                    'previous_received_pieces': old_received,
                    'reversed_logged_pieces': logged_pieces,
                    'new_received_pieces': new_received,
                }
            if d_run is not None:
                d_run.delete()

        snapshot['fabric_refunds'] = fabric_refunds
        snapshot['accessory_refunds'] = accessory_refunds
        snapshot['packaging_material_refunds'] = packaging_refunds
        if finished_goods_reversal is not None:
            snapshot['finished_goods_reversal'] = finished_goods_reversal

        # مسح السجلات التشغيلية للمراحل اللاحقة فقط (مع الاحتفاظ بتعريفات خط السير الديناميكي)
        impact['workshop_evaluations'].delete()
        impact['assembly_stage_records'].delete()
        impact['packaging_requirements'].delete()
        impact['finishing_records'].delete()
        impact['sewing_dispatches'].delete()
        impact['print_dispatches'].delete()
        impact['qc_records'].delete()
        if impact.get('fabric_dispositions') is not None:
            impact['fabric_dispositions'].delete()
        impact['cutting_records'].delete()

        # إعادة ضبط current_step_index لقطع خط السير الديناميكي بدقة دون حذف التعريفات
        routing_rollback_entries = []
        if (getattr(locked_model, 'routing_mode', None) or 'legacy') == 'custom':
            routing_rollback_entries = _reset_custom_routing_pieces_for_rollback(locked_model, target_stage)
            snapshot['routing_pieces_rollback'] = routing_rollback_entries

        # إعادة حالة الموديل وحقوله بدقة إلى target_stage
        _recompute_model_counters_after_rollback(locked_model, target_stage)

        from_label = ROLLBACK_STAGE_LABELS.get(from_stage, from_stage)
        to_label = ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)

        # توثيق في المسار الزمني للموديل
        ModelTimeline.objects.create(
            model=locked_model,
            stage=to_label,
            title=f'تراجع مرحلة ({from_label} ⬅️ {to_label})',
            timestamp_str=timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M'),
            user=performed_by,
            notes=f'سبب التراجع: {reason_clean}',
            details={
                'scope': 'model',
                'from_stage': from_stage,
                'to_stage': target_stage,
                'counts_summary': snapshot['counts_summary'],
                **({'routing_pieces_rollback': routing_rollback_entries} if routing_rollback_entries else {}),
            },
        )

        # 1) الحفظ الدائم في سجل التراجعات ModelStageRollbackLog
        rollback_log = ModelStageRollbackLog.objects.create(
            model_item=locked_model,
            model_code=locked_model.model_code,
            from_stage=from_stage,
            to_stage=target_stage,
            reason=reason_clean,
            performed_by=performed_by,
            deleted_records_snapshot=snapshot,
        )

        # 2) الحفظ الدائم في سجل المراقبة العام AuditLog (حتى لو المنفّذ sudo)
        counts = snapshot['counts_summary']
        total_deleted = sum(counts.values())
        routing_audit_suffix = ''
        if routing_rollback_entries:
            pieces_summary = '، '.join(
                f"{e['piece_name']}: خطوة {e['previous_step_index']}⬅️{e['new_step_index']}"
                for e in routing_rollback_entries
            )
            routing_audit_suffix = f' | إعادة ضبط خط السير: {pieces_summary}'
        details_text = (
            f'تراجع مرحلة الموديل {locked_model.model_code} من «{from_label}» إلى «{to_label}» '
            f'— السبب: {reason_clean} '
            f'(سجلات متراجع عنها: {total_deleted}'
            f'{f"، قماش مسترد: {len(fabric_refunds)} لون" if fabric_refunds else ""})'
            f'{routing_audit_suffix}'
        )
        changes_payload = [
            {'field': 'stage', 'label': 'المرحلة', 'old': from_label, 'new': to_label},
            {'field': 'reason', 'label': 'سبب التراجع', 'old': '—', 'new': reason_clean},
            {'field': 'deleted_counts', 'label': 'السجلات المتراجع عنها', 'old': str(total_deleted), 'new': '0'},
            {'field': 'rollback_log_id', 'label': 'معرف سجل التراجع', 'old': '—', 'new': get_ext_id(rollback_log)},
        ]
        for entry in routing_rollback_entries:
            changes_payload.append({
                'field': f"routing_piece_{entry['piece_id']}_step_index",
                'label': f"خطوة القطعة ({entry['piece_name']})",
                'old': str(entry['previous_step_index']),
                'new': str(entry['new_step_index']),
            })
        log_action(
            request,
            section='سجل المراحل والتراجع',
            action_type='model_stage_rollback',
            target_name=locked_model.model_code,
            details=details_text,
            changes=changes_payload,
            user=profile,
            include_sudo=True,
        )
        if request is not None:
            request._audit_already_logged = True

        return rollback_log, locked_model
