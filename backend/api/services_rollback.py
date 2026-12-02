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
from decimal import Decimal

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from .audit_utils import log_action, _jsonable
from .models import (
    AssemblyStageRecord,
    CuttingRecord,
    FabricColor,
    FabricTransaction,
    FinishingRecord,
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
    _resolve_refund_supplier,
    ensure_part_stages,
    get_ext_id,
    get_model_parts,
    get_part_stages,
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
        ModelRoutingPiece.objects.select_for_update()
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


def resolve_model_current_stage(model: ModelItem) -> str:
    """تحديد المرحلة الفعلية الحالية للموديل بدقة من حالته وسجلاته وpart_stages وقطع خط السير."""
    raw_status = (model.status or '').strip()
    raw_part_stages = model.part_stages if isinstance(model.part_stages, dict) else {}
    is_custom = (getattr(model, 'routing_mode', None) or 'legacy') == 'custom'

    has_any_prod_record = (
        model.cutting_records.exists()
        or model.qc_records.exists()
        or model.dispatches.exists()
        or model.sewing_dispatches.exists()
        or model.finishing_records.exists()
        or model.assembly_stage_records.exists()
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
    """حساب القماش الصافي المنصرف للموديل (deduct - add - defect) القابل للاسترداد عند الرجوع للتصميم."""
    model_code = (model.model_code or '').strip()
    txn_filter = Q(model=model)
    if model_code:
        txn_filter = txn_filter | Q(model__isnull=True, model_code_ref__iexact=model_code)

    fabric_net = defaultdict(float)
    for txn in FabricTransaction.objects.filter(txn_filter).values('color_id', 'operation', 'amount'):
        cid = txn['color_id']
        if cid is None:
            continue
        amt = float(txn['amount'] or 0)
        if txn['operation'] == 'deduct':
            fabric_net[cid] += amt
        elif txn['operation'] in ('add', 'defect'):
            fabric_net[cid] -= amt

    results = []
    for cid, raw_net in fabric_net.items():
        net = round(float(raw_net), 2)
        if net <= 0:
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
            'quantity': net,
            'unit': col.fabric.unit if col.fabric else '',
        })
    return results


def _estimate_packaging_refunds(model: ModelItem) -> list:
    """حساب خامات التشغيل/التغليف الصافية المنصرفة للموديل القابلة للاسترداد."""
    model_code = (model.model_code or '').strip()
    txn_filter = Q(model=model)
    if model_code:
        txn_filter = txn_filter | Q(model__isnull=True, model_code_ref__iexact=model_code)

    pack_net = defaultdict(float)
    for txn in PackagingMaterialTransaction.objects.filter(txn_filter).values('size_rule_id', 'operation', 'amount'):
        sr_id = txn['size_rule_id']
        if sr_id is None:
            continue
        amt = float(txn['amount'] or 0)
        if txn['operation'] == 'deduct':
            pack_net[sr_id] += amt
        elif txn['operation'] == 'add':
            pack_net[sr_id] -= amt

    results = []
    for sr_id, raw_net in pack_net.items():
        net = round(float(raw_net), 3)
        if net <= 0:
            continue
        sr = PackagingMaterialSizeRule.objects.select_related('rule').filter(pk=sr_id).first()
        if not sr:
            continue
        results.append({
            'size_rule_pk': sr.pk,
            'material_name': sr.rule.name if sr.rule else '',
            'size_label': sr.size_label or '',
            'quantity': net,
            'unit': sr.rule.unit if sr.rule else '',
        })
    return results


def _collect_impact_querysets(model: ModelItem, target_stage: str) -> dict:
    """تحديد كل مجموعات السجلات التي سيتم التراجع عنها عند العودة إلى `target_stage`."""
    t_idx = _stage_idx(target_stage)

    cutting_qs = model.cutting_records.prefetch_related('color_layers').all() if t_idx < _stage_idx('cutting') else CuttingRecord.objects.none()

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
        'qc_records': qc_qs,
        'qc_stages': qc_stages_to_delete,
        'print_dispatches': print_qs,
        'sewing_dispatches': sewing_qs,
        'finishing_records': finishing_qs,
        'assembly_stage_records': assembly_qs,
        'assembly_stages': asm_stages_to_delete,
        'packaging_requirements': packaging_req_qs,
        'workshop_evaluations': eval_qs,
        'will_refund_fabric': t_idx < _stage_idx('cutting'),
        'will_refund_packaging_materials': t_idx <= _stage_idx('packaging'),
    }


def _summarize_impact(model: ModelItem, target_stage: str) -> dict:
    impact = _collect_impact_querysets(model, target_stage)
    cutting_cnt = impact['cutting_records'].count()
    qc_before_cnt = impact['qc_records'].filter(stage='before_print').count()
    qc_after_print_cnt = impact['qc_records'].filter(stage='after_print').count()
    qc_after_sewing_cnt = impact['qc_records'].filter(stage='after_sewing').count()
    print_cnt = impact['print_dispatches'].count()
    sewing_cnt = impact['sewing_dispatches'].count()
    finishing_cnt = impact['finishing_records'].count()
    assembly_cnt = impact['assembly_stage_records'].count()
    pack_req_cnt = impact['packaging_requirements'].count()
    eval_cnt = impact['workshop_evaluations'].count()

    fabric_refunds = _estimate_fabric_refunds(model) if impact['will_refund_fabric'] else []
    pack_refunds = _estimate_packaging_refunds(model) if impact['will_refund_packaging_materials'] else []

    total_records = (
        cutting_cnt + qc_before_cnt + qc_after_print_cnt + qc_after_sewing_cnt
        + print_cnt + sewing_cnt + finishing_cnt + assembly_cnt + pack_req_cnt + eval_cnt
    )
    items = []
    if cutting_cnt:
        items.append({'key': 'cutting_records', 'label': 'سجلات القص والفرشات', 'count': cutting_cnt})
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
    if pack_req_cnt:
        items.append({'key': 'packaging_requirements', 'label': 'متطلبات التغليف', 'count': pack_req_cnt})
    if eval_cnt:
        items.append({'key': 'workshop_evaluations', 'label': 'تقييمات الورش', 'count': eval_cnt})

    return {
        'total_records': total_records,
        'items': items,
        'counts': {
            'cutting_records': cutting_cnt,
            'qc_before_print': qc_before_cnt,
            'print_dispatches': print_cnt,
            'qc_after_print': qc_after_print_cnt,
            'sewing_dispatches': sewing_cnt,
            'qc_after_sewing': qc_after_sewing_cnt,
            'finishing_records': finishing_cnt,
            'assembly_stage_records': assembly_cnt,
            'packaging_requirements': pack_req_cnt,
            'workshop_evaluations': eval_cnt,
        },
        'fabric_refunds': fabric_refunds,
        'packaging_material_refunds': pack_refunds,
    }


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
        available_targets.append({
            'stage': st,
            'label': ROLLBACK_STAGE_LABELS.get(st, st),
            'steps_back': steps_back,
            'existing_records_count': info['count'],
            'existing_summary': info['summary'],
            'impact': impact_summary,
        })

    return {
        'model_id': get_ext_id(model),
        'model_code': model.model_code,
        'model_type': model.model_type or '',
        'image': model.image or '',
        'routing_mode': getattr(model, 'routing_mode', None) or 'legacy',
        'routing_pieces': _snapshot_custom_routing_pieces(model),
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
            'qc_records': len(qc_list),
            'print_dispatches': len(print_list),
            'sewing_dispatches': len(sewing_list),
            'finishing_records': len(finishing_list),
            'assembly_stage_records': len(assembly_list),
            'packaging_requirements': len(pack_req_list),
            'workshop_evaluations': len(eval_list),
        },
        'cutting_records': cutting_list,
        'qc_records': qc_list,
        'print_dispatches': print_list,
        'sewing_dispatches': sewing_list,
        'finishing_records': finishing_list,
        'assembly_stage_records': assembly_list,
        'packaging_requirements': pack_req_list,
        'workshop_evaluations': eval_list,
    }


def _refund_fabric_for_rollback(model: ModelItem, performed_by: str) -> list:
    """عكس استهلاك القماش المخصوم بأمان (Idempotent) عند التراجع عن القص إلى التصميم."""
    now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
    note = f"استرداد تلقائي للقماش بسبب التراجع عن القص للموديل {model.model_code}"
    if performed_by:
        note += f" بواسطة {performed_by}"

    estimates = _estimate_fabric_refunds(model)
    refunded = []
    for item in estimates:
        net = round(float(item['quantity']), 2)
        if net <= 0:
            continue
        col = (
            FabricColor.objects.select_for_update()
            .select_related('fabric')
            .filter(pk=item['color_pk'])
            .first()
        )
        if not col:
            continue
        col.quantity = round(float(col.quantity or 0) + net, 2)
        col.save(update_fields=['quantity'])

        FabricTransaction.objects.create(
            color=col,
            fabric=col.fabric,
            model=model,
            model_code_ref=model.model_code,
            notes=note,
            operation='add',
            amount=net,
            timestamp=now_str,
            unit_price_snapshot=col.price_per_unit or 0,
            supplier=_resolve_refund_supplier(col.fabric),
        )
        refunded.append({
            'color_id': item['color_id'],
            'color_code': item['color_code'],
            'color_name': item['color_name'],
            'fabric_name': item['fabric_name'],
            'quantity': net,
            'unit': item['unit'],
        })
    return refunded


def _refund_packaging_materials_for_rollback(model: ModelItem, performed_by: str) -> list:
    """عكس استهلاك خامات التغليف المنصرفة بأمان عند التراجع لما قبل التعبئة."""
    now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
    note = f"استرداد تلقائي لخامات التغليف بسبب التراجع للموديل {model.model_code}"
    if performed_by:
        note += f" بواسطة {performed_by}"

    estimates = _estimate_packaging_refunds(model)
    refunded = []
    for item in estimates:
        net = round(float(item['quantity']), 3)
        if net <= 0:
            continue
        sr = (
            PackagingMaterialSizeRule.objects.select_for_update()
            .select_related('rule')
            .filter(pk=item['size_rule_pk'])
            .first()
        )
        if not sr:
            continue
        sr.current_stock = round(float(sr.current_stock or 0) + net, 3)
        sr.save(update_fields=['current_stock', 'updated_at'])

        PackagingMaterialTransaction.objects.create(
            size_rule=sr,
            model=model,
            model_code_ref=model.model_code,
            operation='add',
            amount=net,
            pieces_count=0,
            notes=note,
            timestamp=now_str,
        )
        refunded.append({
            'material_name': item['material_name'],
            'size_label': item['size_label'],
            'quantity': net,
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


def execute_model_stage_rollback(model: ModelItem, target_stage: str, reason: str, request, profile):
    """
    تنفيذ تراجع ذري آمن (Ctrl+Z) للموديل إلى `target_stage`.

    يرجع `(rollback_log, updated_model)` أو يرفع `ValueError` عند عدم صلاحية المرحلة/السبب.
    """
    target_stage = str(target_stage or '').strip()
    reason_clean = str(reason or '').strip()
    if not target_stage or target_stage not in ROLLBACK_STAGE_ORDER:
        raise ValueError('المرحلة المستهدفة غير صالحة.')
    if not reason_clean:
        raise ValueError('سبب التراجع إجباري ويجب توضيحه.')

    performed_by = ''
    if profile is not None:
        performed_by = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
        )
    if not performed_by:
        performed_by = 'النظام'

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update().get(pk=model.pk)
        from_stage = resolve_model_current_stage(locked_model)
        from_idx = _stage_idx(from_stage)
        target_idx = _stage_idx(target_stage)

        if target_idx >= from_idx:
            raise ValueError(
                f'لا يمكن التراجع إلى مرحلة «{ROLLBACK_STAGE_LABELS.get(target_stage, target_stage)}» '
                f'لأنها ليست سابقة للمرحلة الحالية «{ROLLBACK_STAGE_LABELS.get(from_stage, from_stage)}».'
            )

        impact = _collect_impact_querysets(locked_model, target_stage)
        snapshot = _serialize_model_records_snapshot(locked_model, impact)

        # عكس استهلاك القماش وخامات التغليف بأمان قبل حذف السجلات
        fabric_refunds = []
        if impact['will_refund_fabric']:
            fabric_refunds = _refund_fabric_for_rollback(locked_model, performed_by)
        packaging_refunds = []
        if impact['will_refund_packaging_materials']:
            packaging_refunds = _refund_packaging_materials_for_rollback(locked_model, performed_by)

        snapshot['fabric_refunds'] = fabric_refunds
        snapshot['packaging_material_refunds'] = packaging_refunds

        # مسح السجلات التشغيلية للمراحل اللاحقة فقط (مع الاحتفاظ بتعريفات خط السير الديناميكي)
        impact['workshop_evaluations'].delete()
        impact['assembly_stage_records'].delete()
        impact['packaging_requirements'].delete()
        impact['finishing_records'].delete()
        impact['sewing_dispatches'].delete()
        impact['print_dispatches'].delete()
        impact['qc_records'].delete()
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
