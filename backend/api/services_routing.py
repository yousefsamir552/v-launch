from django.db import transaction

from .models_production import (
    CuttingRecord,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    PrintDispatch,
    QCRecord,
    SewingDispatch,
)

ROUTING_STAGE_KEYS = (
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
    'dozens',
)

ROUTING_STAGE_SET = set(ROUTING_STAGE_KEYS)

ROUTING_STAGE_LABELS = {
    'design': 'التصميم',
    'cutting': 'القص',
    'qc_before_print': 'عد قبل الطباعة',
    'printing': 'المطابع / التطريز',
    'qc_after_print': 'عد بعد الطباعة',
    'sewing': 'المكن والخياطة',
    'qc_after_sewing': 'عد بعد المكن',
    'finishing': 'التشطيب',
    'ironing': 'المكواة',
    'packaging': 'التعبئة والتغليف',
    'dozens': 'الدست',
}

ROUTING_STAGE_ORDER_MAP = {key: idx for idx, key in enumerate(ROUTING_STAGE_KEYS)}

QC_STAGE_TO_ROUTING_KEY = {
    'before_print': 'qc_before_print',
    'after_print': 'qc_after_print',
    'after_sewing': 'qc_after_sewing',
}

ROUTING_KEY_TO_QC_STAGE = {v: k for k, v in QC_STAGE_TO_ROUTING_KEY.items()}

ROUTING_STAGE_TO_MODEL_STATUS = {
    'design': 'مرحلة التصميم',
    'cutting': 'في القص',
    'qc_before_print': 'العد قبل الطباعة',
    'printing': 'جاهز للطباعة / التجميع',
    'qc_after_print': 'العد بعد الطباعة',
    'sewing': 'جاهز للمكن',
    'qc_after_sewing': 'العد بعد المكن',
    'finishing': 'في التشطيب',
    'ironing': 'في المكواة',
    'packaging': 'في التعبئة والتغليف',
    'dozens': 'جاهز للدَست',
    'completed': 'مكتمل الإنتاج',
}

PRINT_RECEIVED_STATUSES = ('تم الاستلام', 'تم الاستلام بالمصنع')

MAX_COMPILED_STEPS = 40
MIN_LOOP_COUNT = 1
MAX_LOOP_COUNT = 5


class RoutingValidationError(ValueError):
    """خطأ تحقق من صحة مخطط خط السير الديناميكي للموديل."""


def _parse_number(val, default=0.0):
    try:
        num = float(val)
        if num != num or num in (float('inf'), float('-inf')):
            return default
        return round(num, 2)
    except (TypeError, ValueError):
        return default


def _parse_strict_loop_count(raw_val, piece_prefix=''):
    if isinstance(raw_val, bool) or raw_val is None or raw_val == '':
        raise RoutingValidationError(
            f'{piece_prefix}سهم الرجوع / التكرار يتطلب تحديد عدد مرات التكرار (loop_count) بين 1 و 5.'
        )
    try:
        if isinstance(raw_val, float) and not raw_val.is_integer():
            raise ValueError()
        val = int(raw_val)
    except (TypeError, ValueError):
        raise RoutingValidationError(
            f'{piece_prefix}قيمة عدد التكرار (loop_count) على سهم الرجوع غير صالحة؛ يجب أن تكون رقماً صحيحاً بين 1 و 5.'
        )
    if val < MIN_LOOP_COUNT or val > MAX_LOOP_COUNT:
        raise RoutingValidationError(
            f'{piece_prefix}عدد مرات التكرار (loop_count) على سهم الرجوع يجب أن يكون بين {MIN_LOOP_COUNT} و {MAX_LOOP_COUNT}.'
        )
    return val


def normalize_canvas_layout(canvas_layout, piece_name=''):
    """ينظّف ويتحقق من بنية nodes و edges داخل canvas_layout."""
    piece_prefix = f'القطعة «{piece_name}»: ' if piece_name else ''
    if not isinstance(canvas_layout, dict):
        raise RoutingValidationError(f'{piece_prefix}بيانات اللوحة البصرية (canvas_layout) غير صالحة.')

    raw_nodes = canvas_layout.get('nodes')
    raw_edges = canvas_layout.get('edges', [])

    if not isinstance(raw_nodes, list) or len(raw_nodes) == 0:
        raise RoutingValidationError(f'{piece_prefix}يجب إضافة مرحلة واحدة على الأقل داخل اللوحة البصرية.')

    if raw_edges is None:
        raw_edges = []
    if not isinstance(raw_edges, list):
        raise RoutingValidationError(f'{piece_prefix}قائمة الأسهم (edges) غير صالحة.')

    nodes = []
    seen_node_ids = set()
    for idx, raw_node in enumerate(raw_nodes):
        if not isinstance(raw_node, dict):
            raise RoutingValidationError(f'{piece_prefix}بيانات المرحلة رقم {idx + 1} غير صالحة.')
        node_id = str(raw_node.get('id') or '').strip()
        if not node_id:
            raise RoutingValidationError(f'{piece_prefix}كل مرحلة يجب أن تحمل معرفاً (id) غير فارغ.')
        if len(node_id) > 64:
            raise RoutingValidationError(f'{piece_prefix}معرف المرحلة ({node_id}) أطول من الحد المسموح (64 حرفاً).')
        if node_id in seen_node_ids:
            raise RoutingValidationError(f'{piece_prefix}يوجد تكرار في معرف المرحلة ({node_id}).')
        seen_node_ids.add(node_id)

        stage_key = str(raw_node.get('stage_key') or '').strip()
        if stage_key not in ROUTING_STAGE_SET:
            raise RoutingValidationError(
                f'{piece_prefix}المرحلة «{stage_key or "غير محددة"}» غير معتمدة في نظام خط السير.'
            )

        nodes.append({
            'id': node_id,
            'stage_key': stage_key,
            'x': _parse_number(raw_node.get('x'), 0.0),
            'y': _parse_number(raw_node.get('y'), 0.0),
        })

    edges = []
    seen_edge_ids = set()
    for idx, raw_edge in enumerate(raw_edges):
        if not isinstance(raw_edge, dict):
            raise RoutingValidationError(f'{piece_prefix}بيانات السهم رقم {idx + 1} غير صالحة.')
        src = str(raw_edge.get('from') if raw_edge.get('from') is not None else (raw_edge.get('source') or '')).strip()
        dst = str(raw_edge.get('to') if raw_edge.get('to') is not None else (raw_edge.get('target') or '')).strip()
        if src not in seen_node_ids or dst not in seen_node_ids:
            raise RoutingValidationError(
                f'{piece_prefix}أحد الأسهم يشير إلى مرحلة غير موجودة في اللوحة.'
            )
        edge_id = str(raw_edge.get('id') or f'e-{idx + 1}').strip()
        while edge_id in seen_edge_ids:
            edge_id = f'{edge_id}-{idx + 1}'
        seen_edge_ids.add(edge_id)

        is_loop = bool(raw_edge.get('is_loop', False))
        if is_loop:
            loop_count = _parse_strict_loop_count(raw_edge.get('loop_count'), piece_prefix=piece_prefix)
        else:
            loop_count = 0

        edges.append({
            'id': edge_id,
            'from': src,
            'to': dst,
            'is_loop': is_loop,
            'loop_count': loop_count,
        })

    return {'nodes': nodes, 'edges': edges}


def compile_piece_routing_graph(canvas_layout, piece_name=''):
    """
    يترجم مخطط اللوحة البصرية (nodes + edges) إلى قائمة خطوات خطية مرقّمة.

    - يتحقق من وجود عقدة واحدة على الأقل ومن صحة stage_key.
    - يرفض أي حلقة لا نهائية غير محددة بـ loop_count (بين 1 و 5) أو أي مسار ينتج > 40 خطوة.
    - يكتشف عقدة البداية (أول عقدة لا يدخلها سهم غير راجع، مع أولوية لـ design إن وُجدت).
    - يفرد أسهم الرجوع (is_loop=True) بعدد loop_count دورات إضافية مع زيادة cycle_number،
      ثم يكمل المسار العادي بعد العقدة اللاحقة.
    """
    piece_prefix = f'القطعة «{piece_name}»: ' if piece_name else ''
    normalized = normalize_canvas_layout(canvas_layout, piece_name=piece_name)
    nodes = normalized['nodes']
    edges = normalized['edges']

    node_by_id = {n['id']: n for n in nodes}
    forward_edges = [e for e in edges if not e['is_loop']]
    loop_edges = [e for e in edges if e['is_loop']]

    # 1) فحص عدم وجود حلقات لا نهائية في الأسهم غير الراجعة (بما فيها السهم الذاتي بدون is_loop)
    fwd_adj = {n['id']: [] for n in nodes}
    fwd_in_deg = {n['id']: 0 for n in nodes}
    seen_fwd_pairs = set()
    for e in forward_edges:
        src, dst = e['from'], e['to']
        if src == dst:
            raise RoutingValidationError(
                f'{piece_prefix}توجد حلقة ذاتية غير محددة بعدد تكرار (loop_count) على المرحلة «{ROUTING_STAGE_LABELS[node_by_id[src]["stage_key"]]}».'
            )
        pair = (src, dst)
        if pair in seen_fwd_pairs:
            continue
        seen_fwd_pairs.add(pair)
        fwd_adj[src].append(dst)
        fwd_in_deg[dst] += 1

    # كشف الحلقات عبر DFS ثلاثي الألوان (0=غير مزار، 1=قيد الزيارة، 2=مكتمل)
    color = {n['id']: 0 for n in nodes}

    def _has_cycle(u):
        color[u] = 1
        for v in fwd_adj[u]:
            if color[v] == 1:
                return True
            if color[v] == 0 and _has_cycle(v):
                return True
        color[u] = 2
        return False

    for n in nodes:
        if color[n['id']] == 0 and _has_cycle(n['id']):
            raise RoutingValidationError(
                f'{piece_prefix}توجد حلقة لا نهائية غير محددة بعدد تكرار (loop_count) في خط السير. '
                f'يرجى تحويل سهم الرجوع إلى سهم تكرار وتحديد عدد مرات التكرار (1 إلى 5).'
            )

    # 2) منع التفرع العادي المتعدد من نفس المرحلة داخل نفس القطعة (لضمان تسلسل خطي واضح)
    for nid, targets in fwd_adj.items():
        if len(targets) > 1:
            stage_label = ROUTING_STAGE_LABELS[node_by_id[nid]['stage_key']]
            raise RoutingValidationError(
                f'{piece_prefix}لا يمكن خروج أكثر من سهم عادي من مرحلة «{stage_label}» داخل قطعة واحدة؛ '
                f'أنشئ قطعة مستقلة للمسار الموازي.'
            )

    # 3) اكتشاف عقدة البداية: أول عقدة لا يدخلها سهم غير راجع، مع أولوية لـ design إن وُجدت
    start_candidates = [n for n in nodes if fwd_in_deg[n['id']] == 0]
    if not start_candidates:
        raise RoutingValidationError(
            f'{piece_prefix}تعذّر تحديد نقطة بداية لمخطط خط السير بسبب وجود حلقة مغلقة غير محددة.'
        )
    design_starts = [n for n in start_candidates if n['stage_key'] == 'design']
    start_node = design_starts[0] if design_starts else start_candidates[0]

    # 4) بناء المسار الخطي الأساسي من عقدة البداية
    main_path = []
    visited_main = set()
    curr_id = start_node['id']
    while curr_id is not None:
        if curr_id in visited_main:
            raise RoutingValidationError(
                f'{piece_prefix}توجد حلقة لا نهائية غير محددة بعدد تكرار (loop_count) في خط السير.'
            )
        visited_main.add(curr_id)
        main_path.append(node_by_id[curr_id])
        next_list = fwd_adj[curr_id]
        curr_id = next_list[0] if next_list else None

    if len(main_path) != len(nodes):
        raise RoutingValidationError(
            f'{piece_prefix}توجد مراحل غير موصولة بالمسار الرئيسي داخل اللوحة؛ يرجى وصل جميع المراحل بالأسهم.'
        )

    pos = {node['id']: idx for idx, node in enumerate(main_path)}

    # 5) التحقق من صحة أسهم الرجوع / التكرار (يجب أن تعود لمرحلة سابقة أو لنفس المرحلة)
    validated_loops = []
    for idx, e in enumerate(loop_edges):
        src_pos = pos[e['from']]
        dst_pos = pos[e['to']]
        if dst_pos > src_pos:
            raise RoutingValidationError(
                f'{piece_prefix}سهم التكرار يجب أن يعود من مرحلة لاحقة إلى مرحلة سابقة أو لنفس المرحلة.'
            )
        validated_loops.append({
            'idx': idx,
            'from_pos': src_pos,
            'to_pos': dst_pos,
            'loop_count': e['loop_count'],
        })

    # تنظيم أسهم الرجوع حسب نقطة الانطلاق (الأقصر مدى أولاً عند وجود أكثر من سهم)
    loops_by_from = {}
    for lp in validated_loops:
        loops_by_from.setdefault(lp['from_pos'], []).append(lp)
    for from_pos in loops_by_from:
        loops_by_from[from_pos].sort(key=lambda item: -item['to_pos'])

    # 6) تنفيذ المسار وفرد أسهم الرجوع بعدد loop_count دورات إضافية
    remaining = {lp['idx']: lp['loop_count'] for lp in validated_loops}
    stage_visits = {}
    compiled = []

    cursor = 0
    while cursor < len(main_path):
        node = main_path[cursor]
        stage_key = node['stage_key']
        cycle_number = stage_visits.get(stage_key, 0) + 1
        stage_visits[stage_key] = cycle_number

        compiled.append({
            'step_index': len(compiled) + 1,
            'stage_key': stage_key,
            'cycle_number': cycle_number,
            'source_node_id': node['id'],
            'label': ROUTING_STAGE_LABELS.get(stage_key, stage_key),
        })

        if len(compiled) > MAX_COMPILED_STEPS:
            raise RoutingValidationError(
                f'{piece_prefix}عدد الخطوات الناتجة تجاوز الحد الأقصى المسموح به ({MAX_COMPILED_STEPS} خطوة للقطعة). '
                f'يرجى تقليل عدد المراحل أو مرات التكرار.'
            )

        jumped = False
        for lp in loops_by_from.get(cursor, ()):
            if remaining[lp['idx']] > 0:
                remaining[lp['idx']] -= 1
                # إعادة تصفير عدادات الحلقات الداخلية المحصورة تماماً داخل هذه الحلقة
                for other in validated_loops:
                    if other['idx'] != lp['idx'] and lp['to_pos'] <= other['to_pos'] and other['from_pos'] <= lp['from_pos']:
                        remaining[other['idx']] = other['loop_count']
                cursor = lp['to_pos']
                jumped = True
                break

        if not jumped:
            cursor += 1

    # إضافة رقم الدورة للتسمية عند تكرار نفس المرحلة أكثر من مرة
    for step in compiled:
        sk = step['stage_key']
        base_label = ROUTING_STAGE_LABELS.get(sk, sk)
        if stage_visits.get(sk, 1) > 1:
            step['label'] = f'{base_label} (دورة {step["cycle_number"]})'
        else:
            step['label'] = base_label

    return compiled


def validate_and_compile_routing_payload(payload):
    """
    يتحقق من كامل حمولة خط سير الموديل (groups + pieces) ويترجم جميع القطع
    قبل كتابة أي بيانات في قاعدة البيانات.
    """
    if not isinstance(payload, dict):
        raise RoutingValidationError('بيانات خط سير الموديل غير صالحة.')

    raw_groups = payload.get('groups', [])
    raw_pieces = payload.get('pieces', [])

    if raw_groups is None:
        raw_groups = []
    if not isinstance(raw_groups, list):
        raise RoutingValidationError('قائمة المجموعات (groups) غير صالحة.')
    if not isinstance(raw_pieces, list) or len(raw_pieces) == 0:
        raise RoutingValidationError('يجب إضافة قطعة واحدة على الأقل داخل خط سير الموديل.')

    groups_spec = []
    group_key_to_idx = {}
    group_name_to_idx = {}

    for idx, raw_grp in enumerate(raw_groups):
        if not isinstance(raw_grp, dict):
            raise RoutingValidationError(f'بيانات المجموعة رقم {idx + 1} غير صالحة.')
        name = str(raw_grp.get('name') or '').strip()
        if not name:
            raise RoutingValidationError(f'اسم المجموعة رقم {idx + 1} مطلوب ولا يمكن أن يكون فارغاً.')
        garment_type = str(raw_grp.get('garment_type') or 'custom').strip()[:40] or 'custom'
        try:
            sort_order = max(0, int(raw_grp.get('sort_order', idx)))
        except (TypeError, ValueError):
            sort_order = idx

        groups_spec.append({
            'name': name[:100],
            'garment_type': garment_type,
            'sort_order': sort_order,
        })

        for key_field in ('temp_id', 'id', 'client_id', 'key'):
            raw_k = raw_grp.get(key_field)
            if raw_k not in (None, ''):
                group_key_to_idx[str(raw_k).strip()] = idx
        group_name_to_idx[name.lower()] = idx

    pieces_spec = []
    for idx, raw_piece in enumerate(raw_pieces):
        if not isinstance(raw_piece, dict):
            raise RoutingValidationError(f'بيانات القطعة رقم {idx + 1} غير صالحة.')
        name = str(raw_piece.get('name') or '').strip()
        if not name:
            raise RoutingValidationError(f'اسم القطعة رقم {idx + 1} مطلوب ولا يمكن أن يكون فارغاً.')

        try:
            sort_order = max(0, int(raw_piece.get('sort_order', idx)))
        except (TypeError, ValueError):
            sort_order = idx

        raw_group_ref = None
        for gfield in ('group_id', 'group_temp_id', 'group_key', 'group'):
            if raw_piece.get(gfield) not in (None, ''):
                raw_group_ref = str(raw_piece.get(gfield)).strip()
                break

        group_idx = None
        if raw_group_ref is not None:
            if raw_group_ref in group_key_to_idx:
                group_idx = group_key_to_idx[raw_group_ref]
            elif raw_group_ref.lower() in group_name_to_idx:
                group_idx = group_name_to_idx[raw_group_ref.lower()]
            else:
                raise RoutingValidationError(
                    f'القطعة «{name}» مرتبطة بمجموعة غير موجودة ({raw_group_ref}).'
                )

        raw_layout = raw_piece.get('canvas_layout')
        normalized_layout = normalize_canvas_layout(raw_layout, piece_name=name)
        compiled_steps = compile_piece_routing_graph(normalized_layout, piece_name=name)

        pieces_spec.append({
            'name': name[:100],
            'group_idx': group_idx,
            'sort_order': sort_order,
            'canvas_layout': normalized_layout,
            'steps': compiled_steps,
        })

    return {
        'groups': groups_spec,
        'pieces': pieces_spec,
    }


def save_model_routing(model_item: ModelItem, payload: dict):
    """
    يحفظ مجموعات وقطع وخطوات خط السير الديناميكي للموديل داخل معاملة ذرية
    ويضبط model_item.routing_mode = 'custom'.
    """
    compiled = validate_and_compile_routing_payload(payload)

    with transaction.atomic():
        # الحفاظ على موضع التقدم الحالي لكل قطعة تحمل نفس الاسم (مقيّداً بعدد الخطوات الجديد)
        existing_progress_by_name = {
            (p.name or '').strip().lower(): int(p.current_step_index or 1)
            for p in ModelRoutingPiece.objects.filter(model_item=model_item)
        }

        ModelRoutingPiece.objects.filter(model_item=model_item).delete()
        ModelRoutingGroup.objects.filter(model_item=model_item).delete()

        created_groups = []
        for gspec in compiled['groups']:
            grp = ModelRoutingGroup.objects.create(
                model_item=model_item,
                name=gspec['name'],
                garment_type=gspec['garment_type'],
                sort_order=gspec['sort_order'],
            )
            created_groups.append(grp)

        total_steps = 0
        created_pieces = []
        for pspec in compiled['pieces']:
            grp_obj = created_groups[pspec['group_idx']] if pspec['group_idx'] is not None else None
            steps_list = pspec['steps']
            prev_step = existing_progress_by_name.get(pspec['name'].strip().lower(), 1)
            clamped_step = max(1, min(prev_step, len(steps_list)))

            piece_obj = ModelRoutingPiece.objects.create(
                model_item=model_item,
                group=grp_obj,
                name=pspec['name'],
                sort_order=pspec['sort_order'],
                current_step_index=clamped_step,
                canvas_layout=pspec['canvas_layout'],
            )
            created_pieces.append(piece_obj)
            ModelRoutingStep.objects.bulk_create([
                ModelRoutingStep(
                    piece=piece_obj,
                    step_index=st['step_index'],
                    stage_key=st['stage_key'],
                    cycle_number=st['cycle_number'],
                    source_node_id=st['source_node_id'],
                    label=st['label'],
                )
                for st in steps_list
            ])
            total_steps += len(steps_list)

        _relink_legacy_cutting_records_to_routing(model_item, created_groups, created_pieces)

        if model_item.routing_mode != 'custom':
            model_item.routing_mode = 'custom'
            model_item._skip_timeline_signal = True
            model_item.save(update_fields=['routing_mode'])

    return {
        'groups_count': len(created_groups),
        'pieces_count': len(compiled['pieces']),
        'total_steps': total_steps,
    }


def serialize_model_routing(model_item: ModelItem):
    """يُرجع التمثيل الكامل لخط سير الموديل (للـ GET والـ PUT)."""
    groups = list(model_item.routing_groups.all().order_by('sort_order', 'id'))
    pieces = list(
        model_item.routing_pieces.select_related('group')
        .prefetch_related('steps')
        .all()
        .order_by('sort_order', 'id')
    )
    ext_id = model_item.client_id or str(model_item.pk)

    return {
        'model_id': ext_id,
        'model_code': model_item.model_code,
        'routing_mode': model_item.routing_mode or 'legacy',
        'groups': [
            {
                'id': grp.pk,
                'name': grp.name,
                'garment_type': grp.garment_type or 'custom',
                'sort_order': int(grp.sort_order or 0),
            }
            for grp in groups
        ],
        'pieces': [
            {
                'id': piece.pk,
                'group_id': piece.group_id,
                'group_name': piece.group.name if piece.group_id and piece.group else '',
                'name': piece.name,
                'sort_order': int(piece.sort_order or 0),
                'current_step_index': int(piece.current_step_index or 1),
                'canvas_layout': piece.canvas_layout if isinstance(piece.canvas_layout, dict) else {'nodes': [], 'edges': []},
                'steps': [
                    {
                        'id': step.pk,
                        'step_index': int(step.step_index),
                        'stage_key': step.stage_key,
                        'cycle_number': int(step.cycle_number or 1),
                        'source_node_id': step.source_node_id or '',
                        'label': step.label or ROUTING_STAGE_LABELS.get(step.stage_key, step.stage_key),
                    }
                    for step in sorted(piece.steps.all(), key=lambda s: s.step_index)
                ],
            }
            for piece in pieces
        ],
    }


def normalize_routing_stage_key(stage_key):
    """يوحّد مفتاح المرحلة بين مسميات الفرز القصيرة ومفاتيح خط السير المعتمدة."""
    raw = str(stage_key or '').strip()
    return QC_STAGE_TO_ROUTING_KEY.get(raw, raw)


def get_piece_ordered_steps(piece: ModelRoutingPiece):
    """يرجع خطوات القطعة مرتبة تصاعدياً باستخدام الـ prefetch إن كان محمّلاً."""
    prefetched = getattr(piece, '_prefetched_objects_cache', None) or {}
    if 'steps' in prefetched:
        steps = list(prefetched['steps'])
    else:
        steps = list(piece.steps.all())
    return sorted(steps, key=lambda s: int(s.step_index))


def get_piece_current_step(piece: ModelRoutingPiece, steps=None):
    """يرجع كائن الخطوة الحالية للقطعة، أو None إذا كانت القطعة قد أتمّت جميع خطواتها."""
    ordered = steps if steps is not None else get_piece_ordered_steps(piece)
    if not ordered:
        return None
    cur_idx = int(piece.current_step_index or 1)
    for step in ordered:
        if int(step.step_index) == cur_idx:
            return step
    return None


def _piece_is_in_design_or_cutting(piece: ModelRoutingPiece, steps=None):
    cur_step = get_piece_current_step(piece, steps=steps)
    return cur_step is not None and cur_step.stage_key in ('design', 'cutting')


def _load_model_cuts(model_item: ModelItem, prefetched_cuts=None):
    if prefetched_cuts is not None:
        return list(prefetched_cuts)
    prefetched = getattr(model_item, '_prefetched_objects_cache', None) or {}
    if 'cutting_records' in prefetched:
        return list(prefetched['cutting_records'])
    return list(CuttingRecord.objects.filter(model_id=model_item.pk))


def _load_model_qcs(model_item: ModelItem, prefetched_qc=None):
    if prefetched_qc is not None:
        return list(prefetched_qc)
    prefetched = getattr(model_item, '_prefetched_objects_cache', None) or {}
    if 'qc_records' in prefetched:
        return list(prefetched['qc_records'])
    return list(QCRecord.objects.filter(model_id=model_item.pk))


def _load_model_prints(model_item: ModelItem, prefetched_prints=None):
    if prefetched_prints is not None:
        return list(prefetched_prints)
    prefetched = getattr(model_item, '_prefetched_objects_cache', None) or {}
    if 'dispatches' in prefetched:
        return list(prefetched['dispatches'])
    return list(PrintDispatch.objects.filter(model_id=model_item.pk))


def _load_model_sewings(model_item: ModelItem, prefetched_sewings=None):
    if prefetched_sewings is not None:
        return list(prefetched_sewings)
    prefetched = getattr(model_item, '_prefetched_objects_cache', None) or {}
    if 'sewing_dispatches' in prefetched:
        return list(prefetched['sewing_dispatches'])
    return list(SewingDispatch.objects.filter(model_id=model_item.pk))


LEGACY_PART_JACKET_TOKENS = (
    'jacket', 'coat', 'sweatshirt', 'hoodie', 'cardigan', 'vest',
    'جاكيت', 'جاكت', 'سويتشيرت', 'سويتشرت', 'سويت شيرت', 'هودي', 'معطف', 'بليزر', 'فيست',
)
LEGACY_PART_PANTS_TOKENS = (
    'pants', 'pant', 'trouser', 'trousers', 'shorts', 'short', 'bermuda', 'legging',
    'بنطلون', 'بنطال', 'شورت', 'برمودا', 'سروال',
)
LEGACY_PART_SHIRT_TOKENS = (
    't-shirt', 'tshirt', 'shirt', 'tee', 'top', 'polo', 'body',
    'تيشيرت', 'تيشرت', 'تي شيرت', 'توب', 'قميص', 'بلوزة', 'بلوزه', 'بودي', 'بولو',
    'صدر', 'كم', 'ضهر', 'ظهر', 'كابيشو',
)


def _normalize_legacy_part_type(value) -> str:
    """يطبع مسمى نوع القطعة (عربي/إنجليزي) إلى shirt | pants | jacket أو '' عند عدم التطابق."""
    raw = str(value or '').strip().lower()
    if not raw or raw in ('custom', 'single'):
        return ''
    if raw in LEGACY_PART_JACKET_TOKENS:
        return 'jacket'
    if raw in LEGACY_PART_PANTS_TOKENS:
        return 'pants'
    if raw in LEGACY_PART_SHIRT_TOKENS:
        return 'shirt'
    # فحص الجزئيات: jacket قبل shirt حتى لا تتطابق «سويتشيرت» مع «شيرت»
    if any(tok in raw for tok in LEGACY_PART_JACKET_TOKENS):
        return 'jacket'
    if any(tok in raw for tok in LEGACY_PART_PANTS_TOKENS):
        return 'pants'
    if any(tok in raw for tok in LEGACY_PART_SHIRT_TOKENS):
        return 'shirt'
    return ''


def _resolve_unit_part_type(unit_name: str = '', garment_type: str = '', piece_names=None) -> str:
    """يستنتج التصنيف القياسي (shirt/pants/jacket) لوحدة قص من garment_type أو اسم الوحدة أو أسماء قطعها."""
    clean_gt = str(garment_type or '').strip().lower()
    if clean_gt and clean_gt != 'custom':
        norm = _normalize_legacy_part_type(clean_gt)
        if norm:
            return norm
    norm = _normalize_legacy_part_type(unit_name)
    if norm:
        return norm
    if piece_names:
        for pname in piece_names:
            norm = _normalize_legacy_part_type(pname)
            if norm:
                return norm
    return ''


def _cutting_record_matches_unit_fallback(
    rec,
    unit_name: str = '',
    garment_type: str = '',
    piece_names=None,
    *,
    allow_single_unit_fallback: bool = False,
) -> bool:
    """يطابق سجل قص قديم غير مرتبط (routing_group=None & routing_piece=None) مع وحدة قص في خط السير."""
    if rec.routing_group_id is not None or rec.routing_piece_id is not None:
        return False
    raw_part = (rec.part_type or '').strip().lower()
    norm_name = (unit_name or '').strip().lower()
    if raw_part and norm_name and raw_part == norm_name:
        return True
    rec_norm = _normalize_legacy_part_type(rec.part_type)
    unit_norm = _resolve_unit_part_type(unit_name, garment_type, piece_names=piece_names)
    if rec_norm and unit_norm and rec_norm == unit_norm:
        return True
    if allow_single_unit_fallback:
        return True
    return False


def _match_unlinked_cutting_record_to_unit(rec, unit_specs):
    """يجد أفضل وحدة قص مطابقة لسجل CuttingRecord قديم (غير مرتبط بـ group أو piece)."""
    if not unit_specs:
        return None
    raw_part = (rec.part_type or '').strip().lower()
    if raw_part:
        for spec in unit_specs:
            if (spec.get('name') or '').strip().lower() == raw_part:
                return spec

    rec_norm = _normalize_legacy_part_type(rec.part_type)
    if rec_norm:
        # 1) أولوية لمطابقة garment_type الصريح في المجموعة
        for spec in unit_specs:
            gt = str(spec.get('garment_type') or '').strip().lower()
            if gt and gt != 'custom' and _normalize_legacy_part_type(gt) == rec_norm:
                return spec
        # 2) مطابقة اسم المجموعة / القطعة
        for spec in unit_specs:
            if _normalize_legacy_part_type(spec.get('name') or '') == rec_norm:
                return spec
        # 3) مطابقة أسماء القطع الفرعية داخل المجموعة
        for spec in unit_specs:
            for pname in spec.get('piece_names') or ():
                if _normalize_legacy_part_type(pname) == rec_norm:
                    return spec

    # 4) إن لم توجد مطابقة نوعية وكانت هناك وحدة قص واحدة فقط في خط السير الجديد
    if len(unit_specs) == 1:
        return unit_specs[0]

    return None


def _build_routing_unit_specs(groups, pieces):
    pieces_by_group = {}
    standalone_pieces = []
    for piece in pieces:
        if piece.group_id:
            pieces_by_group.setdefault(piece.group_id, []).append(piece)
        else:
            standalone_pieces.append(piece)

    specs = []
    for grp in groups:
        grp_pieces = pieces_by_group.get(grp.pk, [])
        specs.append({
            'unit_type': 'group',
            'unit_key': f'group:{grp.pk}',
            'id': grp.pk,
            'obj': grp,
            'name': grp.name,
            'garment_type': grp.garment_type or 'custom',
            'piece_names': [p.name for p in grp_pieces],
            'pieces': grp_pieces,
        })
    for piece in standalone_pieces:
        specs.append({
            'unit_type': 'piece',
            'unit_key': f'piece:{piece.pk}',
            'id': piece.pk,
            'obj': piece,
            'name': piece.name,
            'garment_type': 'custom',
            'piece_names': [piece.name],
            'pieces': [piece],
        })
    return specs, pieces_by_group, standalone_pieces


def _compute_custom_unit_cutting_totals(cuts, unit_specs):
    """يحسب (cut_pieces, spreads_count) لكل وحدة قص مع توزيع أي سجل قديم غير مرتبط على وحدة واحدة على الأكثر."""
    totals = {spec['unit_key']: [0, 0] for spec in unit_specs}
    group_key_by_id = {
        spec['id']: spec['unit_key'] for spec in unit_specs if spec['unit_type'] == 'group'
    }
    piece_key_by_id = {
        spec['id']: spec['unit_key'] for spec in unit_specs if spec['unit_type'] == 'piece'
    }

    for rec in cuts:
        if getattr(rec, 'is_sub_cut', False):
            continue
        target_key = None
        if rec.routing_group_id is not None:
            target_key = group_key_by_id.get(rec.routing_group_id)
        elif rec.routing_piece_id is not None:
            target_key = piece_key_by_id.get(rec.routing_piece_id)
        else:
            matched = _match_unlinked_cutting_record_to_unit(rec, unit_specs)
            if matched is not None:
                target_key = matched['unit_key']

        if target_key and target_key in totals:
            totals[target_key][0] += int(rec.pieces_count or 0)
            totals[target_key][1] += 1

    return {k: (v[0], v[1]) for k, v in totals.items()}


def _relink_legacy_cutting_records_to_routing(model_item: ModelItem, created_groups, created_pieces) -> int:
    """يربط تلقائياً سجلات CuttingRecord القديمة (غير المرتبطة بمجموعة/قطعة) بوحدة القص المطابقة في خط السير الجديد."""
    unlinked_cuts = list(
        CuttingRecord.objects.filter(
            model=model_item,
            routing_group__isnull=True,
            routing_piece__isnull=True,
        )
    )
    if not unlinked_cuts:
        return 0

    unit_specs, _, _ = _build_routing_unit_specs(created_groups, created_pieces)
    if not unit_specs:
        return 0

    to_update = []
    for rec in unlinked_cuts:
        matched = _match_unlinked_cutting_record_to_unit(rec, unit_specs)
        if matched is None:
            continue
        if matched['unit_type'] == 'group':
            rec.routing_group = matched['obj']
            rec.routing_piece = None
        else:
            rec.routing_group = None
            rec.routing_piece = matched['obj']
        to_update.append(rec)

    if to_update:
        CuttingRecord.objects.bulk_update(to_update, ['routing_group', 'routing_piece'])
    return len(to_update)


def _cutting_total_for_group(
    cuts,
    group_id: int,
    group_name: str = '',
    garment_type: str = '',
    *,
    piece_names=None,
    allow_single_unit_fallback: bool = False,
):
    """يحسب إجمالي القص الفعلي لمجموعة قص معينة مرة واحدة فقط مع استبعاد القصات الفرعية."""
    total = 0
    spreads = 0
    for rec in cuts:
        if getattr(rec, 'is_sub_cut', False):
            continue
        if rec.routing_group_id == group_id:
            total += int(rec.pieces_count or 0)
            spreads += 1
        elif _cutting_record_matches_unit_fallback(
            rec,
            unit_name=group_name,
            garment_type=garment_type,
            piece_names=piece_names,
            allow_single_unit_fallback=allow_single_unit_fallback,
        ):
            total += int(rec.pieces_count or 0)
            spreads += 1
    return total, spreads


def _cutting_total_for_piece(
    cuts,
    piece_id: int,
    piece_name: str = '',
    *,
    allow_single_unit_fallback: bool = False,
):
    """يحسب إجمالي القص الفعلي لقطعة منفردة غير تابعة لمجموعة مع استبعاد القصات الفرعية."""
    total = 0
    spreads = 0
    for rec in cuts:
        if getattr(rec, 'is_sub_cut', False):
            continue
        if rec.routing_piece_id == piece_id:
            total += int(rec.pieces_count or 0)
            spreads += 1
        elif _cutting_record_matches_unit_fallback(
            rec,
            unit_name=piece_name,
            garment_type='custom',
            allow_single_unit_fallback=allow_single_unit_fallback,
        ):
            total += int(rec.pieces_count or 0)
            spreads += 1
    return total, spreads


def get_model_cutting_units(model: ModelItem, *, prefetched_cuts=None):
    """
    يرجع وحدات القص الفعلية للموديل ذي routing_mode == 'custom':
    - كل ModelRoutingGroup كوحدة قص واحدة (تضم أسماء القطع الفرعية بداخلها).
    - كل ModelRoutingPiece غير مرتبطة بمجموعة كوحدة قص مستقلة.
    الموديلات ذات routing_mode == 'legacy' ترجع قائمة فارغة دون تغيير سلوكها.
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []

    groups = sorted(list(model.routing_groups.all()), key=lambda g: (int(g.sort_order or 0), g.pk))
    pieces = sorted(list(model.routing_pieces.all()), key=lambda p: (int(p.sort_order or 0), p.pk))
    cuts = _load_model_cuts(model, prefetched_cuts=prefetched_cuts)

    unit_specs, pieces_by_group, standalone_pieces = _build_routing_unit_specs(groups, pieces)
    totals_by_unit = _compute_custom_unit_cutting_totals(cuts, unit_specs)

    units = []
    for grp in groups:
        grp_pieces = pieces_by_group.get(grp.pk, [])
        cut_total, spreads_count = totals_by_unit.get(f'group:{grp.pk}', (0, 0))
        is_completed = bool(grp_pieces) and all(
            not _piece_is_in_design_or_cutting(p) for p in grp_pieces
        )
        units.append({
            'unit_type': 'group',
            'unit_key': f'group:{grp.pk}',
            'id': grp.pk,
            'routing_group_id': grp.pk,
            'routing_piece_id': None,
            'name': grp.name,
            'garment_type': grp.garment_type or 'custom',
            'sort_order': int(grp.sort_order or 0),
            'piece_ids': [p.pk for p in grp_pieces],
            'piece_names': [p.name for p in grp_pieces],
            'cut_pieces': cut_total,
            'spreads_count': spreads_count,
            'is_cutting_completed': is_completed,
        })

    for piece in standalone_pieces:
        cut_total, spreads_count = totals_by_unit.get(f'piece:{piece.pk}', (0, 0))
        is_completed = not _piece_is_in_design_or_cutting(piece)
        units.append({
            'unit_type': 'piece',
            'unit_key': f'piece:{piece.pk}',
            'id': piece.pk,
            'routing_group_id': None,
            'routing_piece_id': piece.pk,
            'name': piece.name,
            'garment_type': 'custom',
            'sort_order': int(piece.sort_order or 0),
            'piece_ids': [piece.pk],
            'piece_names': [piece.name],
            'cut_pieces': cut_total,
            'spreads_count': spreads_count,
            'is_cutting_completed': is_completed,
        })

    return units


def get_routing_piece_expected_quantity(
    piece: ModelRoutingPiece,
    step_index=None,
    *,
    prefetched_qc=None,
    prefetched_prints=None,
    prefetched_cuts=None,
    group_name: str = '',
    group_garment_type: str = '',
    single_unit_fallback: bool = False,
):
    """
    يحسب الكمية المتاحة/المتوقعة بدقة لقطعة خط سير عند خطوة معينة:
    1. يبحث عن آخر خطوة سابقة (routing_step_index < step_index) مكتملة في QCRecord أو PrintDispatch لنفس القطعة.
    2. إن لم توجد خطوة سابقة مكتملة، يرجع إلى إجمالي قص المجموعة (routing_group) أو القص المباشر للقطعة
       مع استبعاد الفرشات الفرعية (is_sub_cut=True).
    """
    target_step = int(step_index if step_index is not None else (piece.current_step_index or 1))

    if prefetched_qc is not None:
        piece_qcs = [
            r for r in prefetched_qc
            if r.routing_piece_id == piece.pk
            and r.routing_step_index is not None
            and int(r.routing_step_index) < target_step
        ]
    else:
        piece_qcs = list(
            QCRecord.objects.filter(
                routing_piece_id=piece.pk,
                routing_step_index__isnull=False,
                routing_step_index__lt=target_step,
            )
        )

    qc_totals_by_step = {}
    for rec in piece_qcs:
        s_idx = int(rec.routing_step_index)
        qc_totals_by_step[s_idx] = qc_totals_by_step.get(s_idx, 0) + int(rec.counted_pieces or 0)

    if prefetched_prints is not None:
        piece_prints = [
            d for d in prefetched_prints
            if d.routing_piece_id == piece.pk
            and d.routing_step_index is not None
            and int(d.routing_step_index) < target_step
        ]
    else:
        piece_prints = list(
            PrintDispatch.objects.filter(
                routing_piece_id=piece.pk,
                routing_step_index__isnull=False,
                routing_step_index__lt=target_step,
            )
        )

    print_totals_by_step = {}
    for disp in piece_prints:
        is_received = disp.status in PRINT_RECEIVED_STATUSES
        rec_qty = int(disp.received_pieces or 0)
        pcs_qty = int(disp.pieces_count or 0)
        eff_qty = rec_qty if rec_qty > 0 else (pcs_qty if is_received else 0)
        if eff_qty > 0:
            s_idx = int(disp.routing_step_index)
            print_totals_by_step[s_idx] = print_totals_by_step.get(s_idx, 0) + eff_qty

    best_step = None
    best_qty = 0
    for s_idx, qty in qc_totals_by_step.items():
        if qty > 0 and (best_step is None or s_idx > best_step):
            best_step = s_idx
            best_qty = qty
    for s_idx, qty in print_totals_by_step.items():
        if qty > 0 and (best_step is None or s_idx > best_step):
            best_step = s_idx
            best_qty = qty

    if best_step is not None and best_qty > 0:
        return int(best_qty)

    # لا توجد خطوة سابقة مكتملة في الفرز أو المطابع -> نرجع لإجمالي قص المجموعة أو القطعة (بدون is_sub_cut)
    if prefetched_cuts is not None:
        cuts = prefetched_cuts
    else:
        cuts = list(CuttingRecord.objects.filter(model_id=piece.model_item_id, is_sub_cut=False))

    if piece.group_id:
        resolved_group_name = group_name
        resolved_group_garment_type = group_garment_type
        if not resolved_group_name or not resolved_group_garment_type:
            grp_obj = ModelRoutingGroup.objects.filter(pk=piece.group_id).only('name', 'garment_type').first()
            if grp_obj:
                resolved_group_name = resolved_group_name or grp_obj.name
                resolved_group_garment_type = resolved_group_garment_type or (grp_obj.garment_type or 'custom')
        cut_total, _ = _cutting_total_for_group(
            cuts,
            piece.group_id,
            resolved_group_name,
            resolved_group_garment_type,
            piece_names=[piece.name],
            allow_single_unit_fallback=single_unit_fallback,
        )
        return int(cut_total)

    cut_total, _ = _cutting_total_for_piece(
        cuts,
        piece.pk,
        piece.name,
        allow_single_unit_fallback=single_unit_fallback,
    )
    return int(cut_total)


def sync_custom_model_status(model: ModelItem, save: bool = False):
    """
    يحدّث الحقل التلخيصي model.status للموديلات ذات routing_mode == 'custom'
    بناءً على أقل مرحلة نشطة بين قطع خط السير (للعرض فقط، بدون التأثير على legacy).
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return model.status

    pieces = list(
        ModelRoutingPiece.objects.filter(model_item=model)
        .prefetch_related('steps')
        .order_by('sort_order', 'id')
    )
    if not pieces:
        return model.status

    active_stage_keys = []
    for piece in pieces:
        steps = get_piece_ordered_steps(piece)
        cur_step = get_piece_current_step(piece, steps=steps)
        if cur_step is not None:
            active_stage_keys.append(cur_step.stage_key)

    if not active_stage_keys:
        new_status = ROUTING_STAGE_TO_MODEL_STATUS['completed']
    else:
        earliest_key = min(
            active_stage_keys,
            key=lambda sk: ROUTING_STAGE_ORDER_MAP.get(sk, 99),
        )
        if earliest_key == 'printing':
            has_open_print = PrintDispatch.objects.filter(
                model=model,
                routing_piece__isnull=False,
            ).exclude(status__in=PRINT_RECEIVED_STATUSES).exists()
            new_status = 'في الطباعة والتطريز' if has_open_print else 'جاهز للطباعة / التجميع'
        elif earliest_key == 'sewing':
            has_open_sewing = SewingDispatch.objects.filter(
                model=model,
            ).exclude(status='تم الاستلام').exists()
            new_status = 'في قسم المكن' if has_open_sewing else 'جاهز للمكن'
        else:
            new_status = ROUTING_STAGE_TO_MODEL_STATUS.get(earliest_key, model.status)

    model.status = new_status
    if save:
        model._skip_timeline_signal = True
        model.save(update_fields=['status', 'updated_at'])
    return new_status


def advance_pieces_after_cutting(model: ModelItem, group=None, piece=None):
    """
    عند إتمام القص لوحدة (routing_group أو routing_piece منفردة أو إنهاء قص الموديل بالكامل):
    تنتقل جميع القطع التابعة لتلك الوحدة التي لا تزال عند خطوة design أو cutting
    تلقائياً إلى الخطوة التالية بعد القص في جدول ModelRoutingStep الخاص بكل قطعة.
    آمن تماماً لـ PostgreSQL (select_for_update بدون outer-join على علاقات nullable).
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []

    qs = ModelRoutingPiece.objects.select_for_update().filter(model_item=model)
    if group is not None:
        grp_id = group.pk if hasattr(group, 'pk') else int(group)
        qs = qs.filter(group_id=grp_id)
    elif piece is not None:
        piece_id = piece.pk if hasattr(piece, 'pk') else int(piece)
        qs = qs.filter(pk=piece_id)

    locked_pieces = list(qs.order_by('sort_order', 'id'))
    transitions = []

    for p in locked_pieces:
        steps = list(ModelRoutingStep.objects.filter(piece_id=p.pk).order_by('step_index'))
        if not steps:
            continue
        cur_idx = int(p.current_step_index or 1)
        cur_step = next((s for s in steps if int(s.step_index) == cur_idx), None)
        if cur_step is None or cur_step.stage_key not in ('design', 'cutting'):
            continue

        # البحث عن أول خطوة تالية بعد التصميم والقص
        next_step = next(
            (
                s for s in steps
                if int(s.step_index) > cur_idx and s.stage_key not in ('design', 'cutting')
            ),
            None,
        )
        new_idx = int(next_step.step_index) if next_step is not None else int(steps[-1].step_index) + 1
        p.current_step_index = new_idx
        p.save(update_fields=['current_step_index'])

        transitions.append({
            'piece_id': p.pk,
            'piece_name': p.name,
            'group_id': p.group_id,
            'old_step_index': cur_idx,
            'new_step_index': new_idx,
            'new_stage_key': next_step.stage_key if next_step is not None else 'completed',
            'new_cycle_number': int(next_step.cycle_number or 1) if next_step is not None else 1,
            'new_stage_label': (
                next_step.label or ROUTING_STAGE_LABELS.get(next_step.stage_key, next_step.stage_key)
                if next_step is not None
                else 'مكتمل'
            ),
        })

    if transitions:
        sync_custom_model_status(model, save=False)

    return transitions


def advance_routing_piece(piece, completed_stage_key: str, completed_step_index=None):
    """
    تتحقق أن القطعة تقف حالياً على الخطوة المطابقة لـ completed_stage_key (و completed_step_index إن أُرسل)
    ثم تقدّم piece.current_step_index إلى الخطوة التالية (أو تعلّمها كمكتملة إن وصلت لآخر خطوة).
    آمن تماماً لـ PostgreSQL (select_for_update على صف القطعة فقط بدون outer-join).
    """
    piece_id = piece.pk if hasattr(piece, 'pk') else int(piece)
    locked_piece = ModelRoutingPiece.objects.select_for_update().get(pk=piece_id)
    steps = list(ModelRoutingStep.objects.filter(piece_id=locked_piece.pk).order_by('step_index'))
    if not steps:
        return {'advanced': False, 'completed': False, 'reason': 'no_steps', 'piece': locked_piece}

    cur_idx = int(locked_piece.current_step_index or 1)
    cur_step = next((s for s in steps if int(s.step_index) == cur_idx), None)
    if cur_step is None:
        return {
            'advanced': False,
            'completed': True,
            'reason': 'already_completed',
            'piece': locked_piece,
            'current_step_index': cur_idx,
        }

    canonical_stage = normalize_routing_stage_key(completed_stage_key)
    if cur_step.stage_key != canonical_stage:
        return {
            'advanced': False,
            'completed': False,
            'reason': 'stage_mismatch',
            'piece': locked_piece,
            'current_step_index': cur_idx,
            'current_stage_key': cur_step.stage_key,
        }

    if completed_step_index is not None and int(completed_step_index) != cur_idx:
        return {
            'advanced': False,
            'completed': False,
            'reason': 'step_mismatch',
            'piece': locked_piece,
            'current_step_index': cur_idx,
            'current_stage_key': cur_step.stage_key,
        }

    next_step = next((s for s in steps if int(s.step_index) > cur_idx), None)
    if next_step is not None:
        locked_piece.current_step_index = int(next_step.step_index)
    else:
        locked_piece.current_step_index = int(steps[-1].step_index) + 1
    locked_piece.save(update_fields=['current_step_index'])

    return {
        'advanced': True,
        'completed': next_step is None,
        'piece': locked_piece,
        'old_step_index': cur_idx,
        'new_step_index': int(locked_piece.current_step_index),
        'next_stage_key': next_step.stage_key if next_step is not None else 'completed',
        'next_cycle_number': int(next_step.cycle_number or 1) if next_step is not None else 1,
        'next_stage_label': (
            next_step.label or ROUTING_STAGE_LABELS.get(next_step.stage_key, next_step.stage_key)
            if next_step is not None
            else 'مكتمل'
        ),
    }


def _sewing_received_total_for_dispatches(dispatches) -> int:
    total = 0
    for disp in dispatches:
        rec = int(getattr(disp, 'received_pieces', 0) or 0)
        pcs = int(getattr(disp, 'pieces_count', 0) or 0)
        if rec > 0:
            total += rec
        elif (getattr(disp, 'status', '') or '') == 'تم الاستلام' and pcs > 0:
            total += pcs
    return total


def get_routing_group_expected_quantity(
    group: ModelRoutingGroup,
    stage_key: str = 'sewing',
    *,
    pieces=None,
    prefetched_cuts=None,
    prefetched_qc=None,
    prefetched_prints=None,
    prefetched_sewings=None,
) -> int:
    """
    يحسب الكمية المتوقعة/الجاهزة لمجموعة خط سير (مثل تيشرت = صدر + كم):
    - عند مرحلة المكن (sewing): الحد الأدنى (min) للكميات الجاهزة بين جميع قطع المجموعة.
    - بعد المكن (qc_after_sewing وما بعدها): إجمالي المستلم من ورش المكن للمجموعة إن وُجد،
      وإلا الحد الأدنى للكميات المتوقعة بين قطع المجموعة.
    """
    canonical = normalize_routing_stage_key(stage_key)
    model_item = group.model_item

    if canonical in ('qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dozens'):
        sewings = _load_model_sewings(model_item, prefetched_sewings=prefetched_sewings)
        grp_sewings = [d for d in sewings if d.routing_group_id == group.pk]
        rec_total = _sewing_received_total_for_dispatches(grp_sewings)
        if rec_total > 0:
            return int(rec_total)

    if pieces is None:
        grp_pieces = list(
            ModelRoutingPiece.objects.filter(model_item_id=group.model_item_id, group_id=group.pk)
            .prefetch_related('steps')
            .order_by('sort_order', 'id')
        )
    else:
        grp_pieces = list(pieces)

    if not grp_pieces:
        cuts = _load_model_cuts(model_item, prefetched_cuts=prefetched_cuts)
        cut_total, _ = _cutting_total_for_group(
            cuts,
            group.pk,
            group.name,
            group.garment_type or 'custom',
        )
        return int(cut_total)

    cuts = _load_model_cuts(model_item, prefetched_cuts=prefetched_cuts)
    qcs = _load_model_qcs(model_item, prefetched_qc=prefetched_qc)
    prints = _load_model_prints(model_item, prefetched_prints=prefetched_prints)

    piece_qtys = []
    for p in grp_pieces:
        qty = get_routing_piece_expected_quantity(
            p,
            int(p.current_step_index or 1),
            prefetched_qc=qcs,
            prefetched_prints=prints,
            prefetched_cuts=cuts,
            group_name=group.name,
            group_garment_type=group.garment_type or 'custom',
        )
        piece_qtys.append(max(0, int(qty)))

    return int(min(piece_qtys)) if piece_qtys else 0


def get_sewing_ready_units(
    model: ModelItem,
    *,
    prefetched_cuts=None,
    prefetched_qc=None,
    prefetched_prints=None,
    prefetched_sewings=None,
):
    """
    قاعدة «تجميع الجروب عند المكن» لموديلات routing_mode == 'custom':
    - المجموعات (ModelRoutingGroup):
      * ممنوع ظهور القطع الفرعية (صدر، كم) ككروت منفصلة في قسم المكن.
      * يظهر كارت المجموعة الواحدة (تيشرت) في ready_units فقط عندما تصل جميع القطع
        الفرعية داخل المجموعة إلى مرحلة sewing (current_stage_key == 'sewing') ولا توجد
        تشغيلة مكن مفتوحة لها بعد.
      * إذا وصلت قطعة واحدة فقط بينما قطعة أخرى لا تزال في مرحلة سابقة (مثل طباعة دورة 2)،
        تُرجع المجموعة في waiting_groups مع توضيح القطع الجاهزة والقطع قيد التنفيذ وموقع كل منها.
      * الكمية الجاهزة للمجموعة = الحد الأدنى (min) للكميات الجاهزة بين القطع المتجمعة.
    - القطع المنفردة (بدون مجموعة): تظهر بكارتها الخاص في ready_units بمجرد وصولها إلى sewing.
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return {
            'ready_units': [],
            'waiting_groups': [],
            'in_sewing_units': [],
        }

    groups = sorted(list(model.routing_groups.all()), key=lambda g: (int(g.sort_order or 0), g.pk))
    pieces = sorted(list(model.routing_pieces.all()), key=lambda p: (int(p.sort_order or 0), p.pk))

    cuts = _load_model_cuts(model, prefetched_cuts=prefetched_cuts)
    qcs = _load_model_qcs(model, prefetched_qc=prefetched_qc)
    prints = _load_model_prints(model, prefetched_prints=prefetched_prints)
    sewings = _load_model_sewings(model, prefetched_sewings=prefetched_sewings)

    pieces_by_group = {}
    standalone_pieces = []
    for piece in pieces:
        if piece.group_id:
            pieces_by_group.setdefault(piece.group_id, []).append(piece)
        else:
            standalone_pieces.append(piece)

    ready_units = []
    waiting_groups = []
    in_sewing_units = []

    for grp in groups:
        grp_pieces = pieces_by_group.get(grp.pk, [])
        if not grp_pieces:
            continue

        piece_states = []
        for p in grp_pieces:
            steps = get_piece_ordered_steps(p)
            cur_idx = int(p.current_step_index or 1)
            cur_step = get_piece_current_step(p, steps=steps)
            cur_stage = cur_step.stage_key if cur_step is not None else 'completed'
            cur_cycle = int(cur_step.cycle_number or 1) if cur_step is not None else 1
            cur_label = (
                cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                if cur_step is not None
                else 'مكتمل'
            )
            exp_qty = get_routing_piece_expected_quantity(
                p,
                cur_idx,
                prefetched_qc=qcs,
                prefetched_prints=prints,
                prefetched_cuts=cuts,
                group_name=grp.name,
            )
            piece_states.append({
                'piece': p,
                'piece_id': p.pk,
                'name': p.name,
                'current_step_index': cur_idx,
                'steps_count': len(steps),
                'current_stage_key': cur_stage,
                'current_stage_label': ROUTING_STAGE_LABELS.get(cur_stage, 'مكتمل' if cur_stage == 'completed' else cur_stage),
                'current_step_label': cur_label,
                'current_cycle_number': cur_cycle,
                'expected_quantity': int(exp_qty),
            })

        at_sewing = [ps for ps in piece_states if ps['current_stage_key'] == 'sewing']
        not_at_sewing = [ps for ps in piece_states if ps['current_stage_key'] != 'sewing']

        if len(at_sewing) == len(piece_states):
            # جميع قطع المجموعة وصلت لمرحلة المكن -> كارت مجموعة واحدة فقط
            avail_qty = min(ps['expected_quantity'] for ps in piece_states) if piece_states else 0
            grp_sewings = [d for d in sewings if d.routing_group_id == grp.pk]
            open_dispatches = [d for d in grp_sewings if (d.status or '') != 'تم الاستلام']
            already_sent = sum(int(d.pieces_count or 0) for d in grp_sewings)
            remaining_qty = max(0, int(avail_qty) - already_sent)

            unit_dict = {
                'unit_type': 'group',
                'unit_key': f'group:{grp.pk}',
                'id': grp.pk,
                'routing_group_id': grp.pk,
                'routing_piece_id': None,
                'name': grp.name,
                'garment_type': grp.garment_type or 'custom',
                'sort_order': int(grp.sort_order or 0),
                'piece_ids': [ps['piece_id'] for ps in piece_states],
                'piece_names': [ps['name'] for ps in piece_states],
                'piece_quantities': [
                    {
                        'piece_id': ps['piece_id'],
                        'piece_name': ps['name'],
                        'quantity': ps['expected_quantity'],
                    }
                    for ps in piece_states
                ],
                'available_quantity': int(avail_qty),
                'already_sent': int(already_sent),
                'remaining_quantity': int(remaining_qty),
                'has_open_dispatch': bool(open_dispatches),
                'is_converged': True,
            }
            if open_dispatches:
                in_sewing_units.append(unit_dict)
            elif remaining_qty > 0 or already_sent == 0:
                ready_units.append(unit_dict)
        elif len(at_sewing) > 0:
            # بعض قطع المجموعة وصلت للمكن بينما أجزاء أخرى لا تزال قيد التنفيذ
            waiting_groups.append({
                'routing_group_id': grp.pk,
                'name': grp.name,
                'garment_type': grp.garment_type or 'custom',
                'sort_order': int(grp.sort_order or 0),
                'total_pieces_count': len(piece_states),
                'ready_pieces_count': len(at_sewing),
                'ready_pieces': [
                    {
                        'piece_id': ps['piece_id'],
                        'name': ps['name'],
                        'current_stage_key': ps['current_stage_key'],
                        'current_step_label': ps['current_step_label'],
                        'current_cycle_number': ps['current_cycle_number'],
                        'expected_quantity': ps['expected_quantity'],
                    }
                    for ps in at_sewing
                ],
                'pending_pieces': [
                    {
                        'piece_id': ps['piece_id'],
                        'name': ps['name'],
                        'current_stage_key': ps['current_stage_key'],
                        'current_stage_label': ps['current_stage_label'],
                        'current_step_label': ps['current_step_label'],
                        'current_cycle_number': ps['current_cycle_number'],
                        'current_step_index': ps['current_step_index'],
                        'steps_count': ps['steps_count'],
                        'expected_quantity': ps['expected_quantity'],
                    }
                    for ps in not_at_sewing
                ],
            })

    # القطع المنفردة غير المرتبطة بمجموعة
    for p in standalone_pieces:
        steps = get_piece_ordered_steps(p)
        cur_idx = int(p.current_step_index or 1)
        cur_step = get_piece_current_step(p, steps=steps)
        if cur_step is None or cur_step.stage_key != 'sewing':
            continue

        exp_qty = get_routing_piece_expected_quantity(
            p,
            cur_idx,
            prefetched_qc=qcs,
            prefetched_prints=prints,
            prefetched_cuts=cuts,
            group_name='',
        )
        pc_sewings = [
            d for d in sewings
            if d.routing_piece_id == p.pk and d.routing_group_id is None
        ]
        open_dispatches = [d for d in pc_sewings if (d.status or '') != 'تم الاستلام']
        already_sent = sum(int(d.pieces_count or 0) for d in pc_sewings)
        remaining_qty = max(0, int(exp_qty) - already_sent)

        unit_dict = {
            'unit_type': 'piece',
            'unit_key': f'piece:{p.pk}',
            'id': p.pk,
            'routing_group_id': None,
            'routing_piece_id': p.pk,
            'name': p.name,
            'garment_type': 'custom',
            'sort_order': int(p.sort_order or 0),
            'piece_ids': [p.pk],
            'piece_names': [p.name],
            'piece_quantities': [
                {
                    'piece_id': p.pk,
                    'piece_name': p.name,
                    'quantity': int(exp_qty),
                }
            ],
            'available_quantity': int(exp_qty),
            'already_sent': int(already_sent),
            'remaining_quantity': int(remaining_qty),
            'has_open_dispatch': bool(open_dispatches),
            'is_converged': True,
        }
        if open_dispatches:
            in_sewing_units.append(unit_dict)
        elif remaining_qty > 0 or already_sent == 0:
            ready_units.append(unit_dict)

    return {
        'ready_units': ready_units,
        'waiting_groups': waiting_groups,
        'in_sewing_units': in_sewing_units,
    }


def advance_routing_group_stage(model: ModelItem, group_id: int, completed_stage_key: str):
    """
    تقدّم جميع القطع التابعة لمجموعة محددة والواقفة حالياً على completed_stage_key
    إلى خطوتها التالية معاً داخل معاملة ذرية آمنة لـ PostgreSQL.
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []

    canonical_stage = normalize_routing_stage_key(completed_stage_key)
    locked_pieces = list(
        ModelRoutingPiece.objects.select_for_update()
        .filter(model_item=model, group_id=group_id)
        .order_by('sort_order', 'id')
    )
    transitions = []
    for p in locked_pieces:
        res = advance_routing_piece(p, canonical_stage)
        if res.get('advanced'):
            transitions.append({
                'piece_id': p.pk,
                'piece_name': p.name,
                'group_id': p.group_id,
                'old_step_index': res.get('old_step_index'),
                'new_step_index': res.get('new_step_index'),
                'next_stage_key': res.get('next_stage_key'),
                'next_stage_label': res.get('next_stage_label'),
            })
    if transitions:
        sync_custom_model_status(model, save=False)
    return transitions


def advance_custom_model_pieces_at_stage(
    model: ModelItem,
    stage_key: str,
    *,
    group_id=None,
    piece_id=None,
    part_type=None,
):
    """
    تقدّم قطع الموديل ذي routing_mode == 'custom' الواقفة على stage_key إلى خطوتها التالية.
    آمنة لـ PostgreSQL (select_for_update على صفوف ModelRoutingPiece بدون outer-join).
    """
    if (getattr(model, 'routing_mode', None) or 'legacy') != 'custom':
        return []

    canonical_stage = normalize_routing_stage_key(stage_key)
    if canonical_stage == 'dest':
        canonical_stage = 'dozens'

    qs = ModelRoutingPiece.objects.select_for_update().filter(model_item=model)
    if group_id is not None:
        qs = qs.filter(group_id=int(group_id))
    elif piece_id is not None:
        qs = qs.filter(pk=int(piece_id))

    locked_pieces = list(qs.order_by('sort_order', 'id'))
    if not locked_pieces:
        return []

    target_pieces = locked_pieces
    if group_id is None and piece_id is None and part_type:
        from .services_pipeline import normalize_part_key
        norm_part = normalize_part_key(part_type)
        group_map = {
            g.pk: g
            for g in ModelRoutingGroup.objects.filter(model_item=model)
        }
        matched = []
        for p in locked_pieces:
            cur_step = get_piece_current_step(p)
            if cur_step is None or cur_step.stage_key != canonical_stage:
                continue
            grp = group_map.get(p.group_id) if p.group_id else None
            grp_type = (grp.garment_type or '').strip().lower() if grp else ''
            grp_norm = normalize_part_key(grp.name) if grp else ''
            pc_norm = normalize_part_key(p.name)
            if norm_part in (grp_type, grp_norm, pc_norm):
                matched.append(p)
        if matched:
            target_pieces = matched

    transitions = []
    for p in target_pieces:
        res = advance_routing_piece(p, canonical_stage)
        if res.get('advanced'):
            transitions.append({
                'piece_id': p.pk,
                'piece_name': p.name,
                'group_id': p.group_id,
                'old_step_index': res.get('old_step_index'),
                'new_step_index': res.get('new_step_index'),
                'next_stage_key': res.get('next_stage_key'),
                'next_stage_label': res.get('next_stage_label'),
            })

    if transitions:
        sync_custom_model_status(model, save=False)
    return transitions


def build_routing_live_tracker(
    model_item: ModelItem,
    *,
    groups_out=None,
    pieces_out=None,
    prefetched_prints=None,
    prefetched_sewings=None,
):
    """
    يبني التتبع الحي المنظّم لكل مجموعة وكل قطعة فرعية بداخلها + القطع المنفردة،
    مع المرحلة الحالية ورقم الدورة ونسبة التقدم step_index / total_steps والحالة الحية.
    """
    if (getattr(model_item, 'routing_mode', None) or 'legacy') != 'custom':
        return {
            'total_pieces': 0,
            'completed_pieces': 0,
            'overall_progress_pct': 0,
            'groups': [],
            'standalone_pieces': [],
            'pieces': [],
        }

    prints = _load_model_prints(model_item, prefetched_prints=prefetched_prints)
    sewings = _load_model_sewings(model_item, prefetched_sewings=prefetched_sewings)

    open_print_by_piece = {}
    for d in prints:
        if d.routing_piece_id and (d.status or '') not in PRINT_RECEIVED_STATUSES:
            open_print_by_piece.setdefault(d.routing_piece_id, d)
    open_print_piece_ids = set(open_print_by_piece.keys())

    open_sewing_by_group = {}
    open_sewing_by_piece = {}
    for d in sewings:
        if (d.status or '') == 'تم الاستلام':
            continue
        if d.routing_group_id:
            open_sewing_by_group.setdefault(d.routing_group_id, d)
        elif d.routing_piece_id:
            open_sewing_by_piece.setdefault(d.routing_piece_id, d)
    open_sewing_group_ids = set(open_sewing_by_group.keys())
    open_sewing_piece_ids = set(open_sewing_by_piece.keys())

    tracker_pieces = []
    tracker_pieces_by_group = {}
    standalone_tracker_pieces = []

    for p in (pieces_out or []):
        total_steps = int(p.get('steps_count') or 0)
        cur_idx = int(p.get('current_step_index') or 1)
        is_completed = bool(p.get('is_completed'))
        cur_stage_key = p.get('current_stage_key') or ('completed' if is_completed else 'design')
        cycle_num = int(p.get('current_cycle_number') or 1)
        displayed_step = total_steps if is_completed else (min(cur_idx, total_steps) if total_steps > 0 else 0)
        completed_steps = total_steps if is_completed else max(0, min(cur_idx - 1, total_steps))
        progress_pct = (
            100
            if is_completed
            else (int(round((displayed_step / float(total_steps)) * 100)) if total_steps > 0 else 0)
        )

        open_print = open_print_by_piece.get(p['id'])
        open_sewing = (
            open_sewing_by_group.get(p['group_id'])
            if p.get('group_id')
            else open_sewing_by_piece.get(p['id'])
        )
        active_workshop = ''
        if cur_stage_key == 'printing' and open_print is not None:
            active_workshop = (open_print.print_house or '').strip()
        elif cur_stage_key == 'sewing' and open_sewing is not None:
            active_workshop = (open_sewing.workshop_name or '').strip()

        if is_completed:
            status_key = 'completed'
            status_label = 'مكتملة'
        elif (
            (cur_stage_key == 'printing' and p['id'] in open_print_piece_ids)
            or (
                cur_stage_key == 'sewing'
                and (
                    (p.get('group_id') and p['group_id'] in open_sewing_group_ids)
                    or p['id'] in open_sewing_piece_ids
                )
            )
            or cur_stage_key in ('cutting', 'finishing', 'ironing', 'packaging', 'dozens')
        ):
            status_key = 'in_progress'
            status_label = 'قيد التنفيذ'
        else:
            status_key = 'ready'
            status_label = 'جاهزة'

        raw_steps = p.get('steps') or []
        steps_progress = [
            {
                'step_index': int(st.get('step_index') or 0),
                'stage_key': st.get('stage_key') or '',
                'cycle_number': int(st.get('cycle_number') or 1),
                'label': st.get('label') or ROUTING_STAGE_LABELS.get(st.get('stage_key') or '', st.get('stage_key') or ''),
                'status': (
                    'completed'
                    if is_completed or int(st.get('step_index') or 0) < cur_idx
                    else ('current' if int(st.get('step_index') or 0) == cur_idx else 'upcoming')
                ),
            }
            for st in raw_steps
        ]

        item = {
            'piece_id': p['id'],
            'piece_name': p['name'],
            'group_id': p.get('group_id'),
            'group_name': p.get('group_name') or '',
            'current_step_index': displayed_step,
            'raw_step_index': cur_idx,
            'completed_steps': completed_steps,
            'total_steps': total_steps,
            'progress_pct': progress_pct,
            'current_stage_key': cur_stage_key,
            'current_stage_label': (
                'مكتمل الإنتاج'
                if is_completed
                else ROUTING_STAGE_LABELS.get(cur_stage_key, cur_stage_key)
            ),
            'current_step_label': p.get('current_step_label') or 'مكتمل',
            'cycle_number': cycle_num,
            'is_completed': is_completed,
            'status': status_key,
            'status_label': status_label,
            'active_workshop': active_workshop,
            'waiting_for_siblings': False,
            'waiting_sibling_names': [],
            'expected_quantity': int(p.get('expected_quantity') or 0),
            'steps': steps_progress,
        }
        tracker_pieces.append(item)
        if p.get('group_id'):
            tracker_pieces_by_group.setdefault(p['group_id'], []).append(item)
        else:
            standalone_tracker_pieces.append(item)

    tracker_groups = []
    for g in (groups_out or []):
        gp = tracker_pieces_by_group.get(g['id'], [])
        at_sewing_pieces = [item for item in gp if item['current_stage_key'] == 'sewing']
        pending_for_sewing = [
            item for item in gp
            if item['current_stage_key'] != 'sewing' and not item['is_completed']
            and ROUTING_STAGE_ORDER_MAP.get(item['current_stage_key'], 99) < ROUTING_STAGE_ORDER_MAP['sewing']
        ]
        all_at_sewing = bool(gp) and len(at_sewing_pieces) == len(gp)
        is_waiting_for_convergence = bool(at_sewing_pieces) and bool(pending_for_sewing)
        pending_names = [item['piece_name'] for item in pending_for_sewing]

        if is_waiting_for_convergence:
            for item in at_sewing_pieces:
                item['waiting_for_siblings'] = True
                item['waiting_sibling_names'] = pending_names

        all_completed = bool(gp) and all(item['is_completed'] for item in gp)
        avg_pct = (
            int(round(sum(item['progress_pct'] for item in gp) / float(len(gp))))
            if gp
            else 0
        )
        open_grp_sew = open_sewing_by_group.get(g['id'])
        tracker_groups.append({
            'group_id': g['id'],
            'group_name': g['name'],
            'garment_type': g.get('garment_type') or 'custom',
            'is_converged_for_sewing': all_at_sewing,
            'is_waiting_for_convergence': is_waiting_for_convergence,
            'ready_for_sewing_count': len(at_sewing_pieces),
            'pending_for_sewing_names': pending_names,
            'active_sewing_workshop': (open_grp_sew.workshop_name or '').strip() if open_grp_sew is not None else '',
            'is_completed': all_completed,
            'progress_pct': avg_pct,
            'pieces': gp,
        })

    completed_count = sum(1 for item in tracker_pieces if item['is_completed'])
    overall_pct = (
        int(round(sum(item['progress_pct'] for item in tracker_pieces) / float(len(tracker_pieces))))
        if tracker_pieces
        else 0
    )

    return {
        'total_pieces': len(tracker_pieces),
        'completed_pieces': completed_count,
        'overall_progress_pct': overall_pct,
        'groups': tracker_groups,
        'standalone_pieces': standalone_tracker_pieces,
        'pieces': tracker_pieces,
    }


def build_model_routing_summary(
    model_item: ModelItem,
    *,
    prefetched_cuts=None,
    prefetched_qc=None,
    prefetched_prints=None,
    prefetched_sewings=None,
):
    """
    ملخص خط سير الموديل يُدمج في ModelItemSerializer و StateViewSet بدون N+1 queries.
    يرجع routing_groups و routing_pieces كاملة (مع الخطوة الحالية والكمية المتوقعة)
    بالإضافة إلى routing_pieces_summary و routing_cutting_units و routing_sewing_units و routing_live_tracker.
    """
    routing_mode = getattr(model_item, 'routing_mode', None) or 'legacy'
    if routing_mode != 'custom':
        # الموديلات التقليدية لا تحتاج تحميل أي تفاصيل إضافية
        return {
            'routing_mode': routing_mode,
            'routing_groups': [],
            'routing_pieces': [],
            'routing_pieces_summary': [],
            'routing_cutting_units': [],
            'routing_sewing_units': {
                'ready_units': [],
                'waiting_groups': [],
                'in_sewing_units': [],
            },
            'routing_live_tracker': {
                'total_pieces': 0,
                'completed_pieces': 0,
                'overall_progress_pct': 0,
                'groups': [],
                'standalone_pieces': [],
                'pieces': [],
            },
        }

    groups = sorted(list(model_item.routing_groups.all()), key=lambda g: (int(g.sort_order or 0), g.pk))
    group_name_by_id = {g.pk: g.name for g in groups}
    group_garment_by_id = {g.pk: (g.garment_type or 'custom') for g in groups}
    pieces = sorted(list(model_item.routing_pieces.all()), key=lambda p: (int(p.sort_order or 0), p.pk))

    cuts = _load_model_cuts(model_item, prefetched_cuts=prefetched_cuts)
    qcs = _load_model_qcs(model_item, prefetched_qc=prefetched_qc)
    prints = _load_model_prints(model_item, prefetched_prints=prefetched_prints)
    sewings = _load_model_sewings(model_item, prefetched_sewings=prefetched_sewings)

    unit_specs, pieces_by_group, _standalone = _build_routing_unit_specs(groups, pieces)
    totals_by_unit = _compute_custom_unit_cutting_totals(cuts, unit_specs)
    is_single_unit = len(unit_specs) == 1

    groups_out = []
    for g in groups:
        grp_pieces = pieces_by_group.get(g.pk, [])
        cut_total, spreads_count = totals_by_unit.get(f'group:{g.pk}', (0, 0))
        is_cut_done = bool(grp_pieces) and all(
            not _piece_is_in_design_or_cutting(p) for p in grp_pieces
        )
        groups_out.append({
            'id': g.pk,
            'name': g.name,
            'garment_type': g.garment_type or 'custom',
            'sort_order': int(g.sort_order or 0),
            'piece_ids': [p.pk for p in grp_pieces],
            'piece_names': [p.name for p in grp_pieces],
            'cut_pieces': cut_total,
            'spreads_count': spreads_count,
            'is_cutting_completed': is_cut_done,
        })

    pieces_out = []
    for p in pieces:
        steps = get_piece_ordered_steps(p)
        cur_idx = int(p.current_step_index or 1)
        cur_step = get_piece_current_step(p, steps=steps)
        grp_name = group_name_by_id.get(p.group_id, '') if p.group_id else ''
        grp_gt = group_garment_by_id.get(p.group_id, 'custom') if p.group_id else 'custom'
        expected_qty = get_routing_piece_expected_quantity(
            p,
            cur_idx,
            prefetched_qc=qcs,
            prefetched_prints=prints,
            prefetched_cuts=cuts,
            group_name=grp_name,
            group_garment_type=grp_gt,
            single_unit_fallback=is_single_unit,
        )
        # عند مرحلة العد بعد المكن، نعتمد كمية المكن المستلمة للمجموعة/القطعة إن وُجدت
        if cur_step is not None and cur_step.stage_key == 'qc_after_sewing':
            if p.group_id:
                grp_sew_rec = _sewing_received_total_for_dispatches(
                    [d for d in sewings if d.routing_group_id == p.group_id]
                )
                if grp_sew_rec > 0:
                    expected_qty = grp_sew_rec
            else:
                pc_sew_rec = _sewing_received_total_for_dispatches(
                    [d for d in sewings if d.routing_piece_id == p.pk and d.routing_group_id is None]
                )
                if pc_sew_rec > 0:
                    expected_qty = pc_sew_rec

        is_completed = cur_step is None and len(steps) > 0
        pieces_out.append({
            'id': p.pk,
            'name': p.name,
            'group_id': p.group_id,
            'group_name': grp_name,
            'group_garment_type': group_garment_by_id.get(p.group_id, 'custom') if p.group_id else 'custom',
            'sort_order': int(p.sort_order or 0),
            'current_step_index': cur_idx,
            'current_stage_key': cur_step.stage_key if cur_step is not None else 'completed',
            'current_cycle_number': int(cur_step.cycle_number or 1) if cur_step is not None else 1,
            'current_step_label': (
                cur_step.label or ROUTING_STAGE_LABELS.get(cur_step.stage_key, cur_step.stage_key)
                if cur_step is not None
                else 'مكتمل'
            ),
            'is_completed': is_completed,
            'expected_quantity': int(expected_qty),
            'steps_count': len(steps),
            'stage_keys': [s.stage_key for s in steps],
            'steps': [
                {
                    'id': s.pk,
                    'step_index': int(s.step_index),
                    'stage_key': s.stage_key,
                    'cycle_number': int(s.cycle_number or 1),
                    'source_node_id': s.source_node_id or '',
                    'label': s.label or ROUTING_STAGE_LABELS.get(s.stage_key, s.stage_key),
                }
                for s in steps
            ],
        })

    cutting_units = get_model_cutting_units(model_item, prefetched_cuts=cuts)
    sewing_units = get_sewing_ready_units(
        model_item,
        prefetched_cuts=cuts,
        prefetched_qc=qcs,
        prefetched_prints=prints,
        prefetched_sewings=sewings,
    )
    live_tracker = build_routing_live_tracker(
        model_item,
        groups_out=groups_out,
        pieces_out=pieces_out,
        prefetched_prints=prints,
        prefetched_sewings=sewings,
    )

    # Omit duplicated nested `steps` objects inside `routing_pieces_summary` (full `steps` remain on `routing_pieces`).
    pieces_summary_out = [
        {k: v for k, v in piece_dict.items() if k != 'steps'}
        for piece_dict in pieces_out
    ]

    return {
        'routing_mode': routing_mode,
        'routing_groups': groups_out,
        'routing_pieces': pieces_out,
        'routing_pieces_summary': pieces_summary_out,
        'routing_cutting_units': cutting_units,
        'routing_sewing_units': sewing_units,
        'routing_live_tracker': live_tracker,
    }


def derive_part_composition_from_routing_payload(payload: dict):
    """
    يشتق تكوين القطع المتوافق مع النظام القديم (`garment_composition`, `garment_parts`)
    من مجموعات وقطع خط السير الديناميكي لضمان استمرار عمل كل التقارير والفلاتر القديمة.
    """
    if not isinstance(payload, dict):
        return 'two_pieces', ['shirt', 'pants']

    raw_groups = payload.get('groups') or []
    raw_pieces = payload.get('pieces') or []

    shirt_tokens = (
        'tshirt', 't-shirt', 'tee', 'shirt', 'body',
        'تيشرت', 'تيشيرت', 'تي شيرت', 'صدر', 'كم', 'ضهر', 'ظهر', 'كابيشو', 'بودي',
    )
    pants_tokens = (
        'pants', 'pant', 'trouser', 'trousers', 'shorts', 'short', 'bermuda',
        'بنطلون', 'بنطال', 'شورت', 'برمودا',
    )
    jacket_tokens = ('jacket', 'جاكيت', 'معطف', 'سويتشرت', 'هودي')

    detected = []

    def _scan_text(text_val):
        txt = str(text_val or '').strip().lower()
        if not txt:
            return
        if any(tok in txt for tok in pants_tokens) and 'pants' not in detected:
            detected.append('pants')
        if any(tok in txt for tok in jacket_tokens) and 'jacket' not in detected:
            detected.append('jacket')
        if any(tok in txt for tok in shirt_tokens) and 'shirt' not in detected:
            detected.append('shirt')

    for grp in raw_groups:
        if isinstance(grp, dict):
            _scan_text(grp.get('garment_type'))
            _scan_text(grp.get('name'))

    for pc in raw_pieces:
        if isinstance(pc, dict):
            _scan_text(pc.get('name'))

    order_map = {'shirt': 0, 'pants': 1, 'jacket': 2}
    ordered_parts = sorted(detected, key=lambda k: order_map.get(k, 9))

    if 'jacket' in ordered_parts and ('shirt' in ordered_parts or 'pants' in ordered_parts):
        return 'three_pieces', ordered_parts
    if 'shirt' in ordered_parts and 'pants' in ordered_parts:
        return 'two_pieces', ['shirt', 'pants']
    if ordered_parts == ['pants']:
        return 'pants_only', ['pants']
    if ordered_parts == ['shirt']:
        return 'tshirt_only', ['shirt']
    if ordered_parts == ['jacket']:
        return 'tshirt_only', ['jacket']

    if len(raw_groups) >= 2 or len(raw_pieces) >= 2:
        return 'two_pieces', ['shirt', 'pants']
    return 'tshirt_only', ['single']


def _stage_rank_for_routing(stage_key: str) -> int:
    raw = str(stage_key or '').strip()
    if raw == 'dest':
        raw = 'dozens'
    if raw == 'completed':
        return len(ROUTING_STAGE_KEYS)
    return ROUTING_STAGE_ORDER_MAP.get(raw, 0)


def inspect_model_routing_progress(model: ModelItem) -> dict:
    """
    يفحص حالة الموديل الحالية (هل هو Legacy وله خامات/مراحل مسجلة؟ وما أعلى مرحلة وصل إليها
    وملخص الخامات المصروفة) بشكل آمن لـ PostgreSQL.
    """
    from decimal import Decimal
    from django.db.models import Q
    from .models import (
        AccessoryTransaction,
        AssemblyStageRecord,
        FabricTransaction,
        FinishingRecord,
        ModelAccessory,
    )
    from .services_rollback import resolve_model_current_stage

    routing_mode = getattr(model, 'routing_mode', None) or 'legacy'
    model_code = (model.model_code or '').strip()

    spreads_count = CuttingRecord.objects.filter(model=model).count()
    qc_count = QCRecord.objects.filter(model=model).count()
    print_count = PrintDispatch.objects.filter(model=model).count()
    sewing_count = SewingDispatch.objects.filter(model=model).count()
    finishing_count = FinishingRecord.objects.filter(model=model).count()
    assembly_count = AssemblyStageRecord.objects.filter(model=model).count()

    has_stage_records = any([
        spreads_count, qc_count, print_count, sewing_count, finishing_count, assembly_count,
    ])

    txn_q = Q(model=model)
    if model_code:
        txn_q = txn_q | Q(model__isnull=True, model_code_ref__iexact=model_code)

    fabric_net = {}
    for txn in FabricTransaction.objects.filter(txn_q).values('color_id', 'operation', 'amount'):
        cid = txn['color_id']
        if cid is None:
            continue
        amt = float(txn['amount'] or 0)
        if txn['operation'] == 'deduct':
            fabric_net[cid] = fabric_net.get(cid, 0.0) + amt
        elif txn['operation'] in ('add', 'defect'):
            fabric_net[cid] = fabric_net.get(cid, 0.0) - amt
    fabric_kg_used = round(sum(v for v in fabric_net.values() if v > 0), 3)

    acc_net = {}
    for txn in AccessoryTransaction.objects.filter(txn_q).values('accessory_id', 'operation', 'amount'):
        aid = txn['accessory_id']
        if aid is None:
            continue
        amt = float(txn['amount'] or 0)
        if txn['operation'] == 'deduct':
            acc_net[aid] = acc_net.get(aid, 0.0) + amt
        elif txn['operation'] == 'add':
            acc_net[aid] = acc_net.get(aid, 0.0) - amt

    issued_model_acc_count = ModelAccessory.objects.filter(model=model, is_issued=True).count()
    positive_acc_txns = sum(1 for v in acc_net.values() if round(v, 3) > 0)
    issued_accessories_count = max(issued_model_acc_count, positive_acc_txns)

    has_consumed_materials = (fabric_kg_used > 0) or (issued_accessories_count > 0)
    raw_status = (getattr(model, 'status', '') or '').strip()
    in_non_design_status = raw_status not in ('مرحلة التصميم', 'تصميم', '')

    is_legacy_with_progress = (
        routing_mode == 'legacy'
        and (has_stage_records or has_consumed_materials or in_non_design_status)
    )

    # حساب أعلى مرحلة وصل إليها الموديل فعلياً (بدون تجاوزها أبداً)
    candidates = ['design']
    resolved = resolve_model_current_stage(model)
    if resolved == 'dest':
        resolved = 'dozens'
    candidates.append(resolved)

    if spreads_count > 0 or fabric_kg_used > 0:
        candidates.append('cutting')
    if QCRecord.objects.filter(model=model, stage='before_print').exists():
        candidates.append('qc_before_print')
    if print_count > 0:
        candidates.append('printing')
    if QCRecord.objects.filter(model=model, stage='after_print').exists():
        candidates.append('qc_after_print')
    if sewing_count > 0:
        candidates.append('sewing')
    if QCRecord.objects.filter(model=model, stage='after_sewing').exists():
        candidates.append('qc_after_sewing')
    if finishing_count > 0:
        candidates.append('finishing')
    for st in AssemblyStageRecord.objects.filter(model=model).values_list('stage', flat=True):
        candidates.append('dozens' if st == 'dest' else st)
    if isinstance(model.part_stages, dict):
        for st in model.part_stages.values():
            norm_st = 'dozens' if st == 'dest' else str(st or '').strip()
            if norm_st in ROUTING_STAGE_SET or norm_st == 'completed':
                candidates.append(norm_st)

    highest_stage = max(candidates, key=_stage_rank_for_routing)
    highest_rank = _stage_rank_for_routing(highest_stage)
    highest_label = (
        'مكتمل الإنتاج'
        if highest_stage == 'completed'
        else ROUTING_STAGE_LABELS.get(highest_stage, highest_stage)
    )

    return {
        'routing_mode': routing_mode,
        'is_legacy_with_progress': is_legacy_with_progress,
        'has_stage_records': has_stage_records,
        'has_consumed_materials': has_consumed_materials,
        'highest_reached_stage': highest_stage,
        'highest_reached_stage_label': highest_label,
        'highest_stage_rank': highest_rank,
        'consumed_summary': {
            'fabric_kg_used': fabric_kg_used,
            'spreads_count': spreads_count,
            'issued_accessories_count': issued_accessories_count,
            'qc_records_count': qc_count,
            'print_dispatches_count': print_count,
            'sewing_dispatches_count': sewing_count,
        },
    }


def build_routing_conversion_preview(model: ModelItem, proposed_payload: dict) -> dict:
    """
    يبني معاينة تحويل الموديل التقليدي إلى خط سير ديناميكي مخصص:
    - يكشف هل للموديل استهلاك خامات أو مراحل مسجلة (is_legacy_with_progress).
    - يحسب أعلى مرحلة وصل إليها الموديل (highest_reached_stage).
    - يقيّد الخطوات المسموحة لكل قطعة في المخطط المقترح بحيث لا تتجاوز أعلى مرحلة.
    """
    compiled = validate_and_compile_routing_payload(proposed_payload)
    progress = inspect_model_routing_progress(model)
    highest_rank = progress['highest_stage_rank']

    groups_spec = compiled['groups']
    pieces_preview = []
    for idx, pspec in enumerate(compiled['pieces']):
        grp_name = (
            groups_spec[pspec['group_idx']]['name']
            if pspec['group_idx'] is not None and pspec['group_idx'] < len(groups_spec)
            else ''
        )
        all_steps = pspec['steps']
        allowed_steps = [
            st for st in all_steps
            if _stage_rank_for_routing(st['stage_key']) <= highest_rank
        ]
        if not allowed_steps and all_steps:
            # في حال لم تبدأ القطعة بمرحلة design وكانت أعلى مرحلة هي design، نتيح الخطوة الأولى على الأقل إذا كانت <= rank، وإلا تبقى فارغة
            allowed_steps = []
        default_step_idx = (
            allowed_steps[-1]['step_index']
            if allowed_steps
            else (all_steps[0]['step_index'] if all_steps else 1)
        )
        pieces_preview.append({
            'piece_index': idx,
            'piece_name': pspec['name'],
            'group_name': grp_name,
            'total_steps': len(all_steps),
            'allowed_steps': allowed_steps,
            'all_steps': all_steps,
            'default_step_index': default_step_idx,
        })

    return {
        'model_id': model.client_id or str(model.pk),
        'model_code': model.model_code,
        'routing_mode': progress['routing_mode'],
        'is_legacy_with_progress': progress['is_legacy_with_progress'],
        'highest_reached_stage': progress['highest_reached_stage'],
        'highest_reached_stage_label': progress['highest_reached_stage_label'],
        'highest_stage_rank': highest_rank,
        'consumed_summary': progress['consumed_summary'],
        'pieces': pieces_preview,
    }


def convert_legacy_model_to_dynamic_routing(
    model: ModelItem,
    *,
    mode: str,
    routing_payload: dict,
    piece_placements=None,
    request=None,
    profile=None,
):
    """
    تحويل ذري آمن من النظام التقليدي (Legacy) إلى خط السير الديناميكي:
    - mode == 'reset_and_refund': استرداد ذري للقماش والإكسسوارات للمخازن، مسح سجلات التنفيذ،
      وحفظ خط السير الجديد مع بدء جميع القطع من الخطوة 1 (التصميم).
    - mode == 'preserve_and_place': الإبقاء على الخامات والسجلات، والتحقق الصارم سيرفرياً من أن
      موضع كل قطعة لا يتجاوز highest_reached_stage للموديل.
    """
    from decimal import Decimal
    from django.utils import timezone
    from .audit_utils import log_action
    from .models import (
        AssemblyStageRecord,
        CuttingFabricDisposition,
        DozenProductionRun,
        FinishedGoodsStock,
        FinishingRecord,
        Invoice,
        InvoiceItem,
        ModelTimeline,
        PackagingRequirement,
        WorkshopEvaluation,
    )
    from .services_pipeline import refund_model_consumed_inventory

    clean_mode = str(mode or '').strip()
    if clean_mode not in ('reset_and_refund', 'preserve_and_place'):
        raise RoutingValidationError(
            'وضع التحويل غير صالح؛ يجب اختيار "reset_and_refund" أو "preserve_and_place".'
        )

    compiled = validate_and_compile_routing_payload(routing_payload)
    derived_comp, derived_parts = derive_part_composition_from_routing_payload(routing_payload)

    performed_by = 'مسؤول التصميم'
    if profile is not None:
        performed_by = (
            str(getattr(profile, 'real_name', '') or '').strip()
            or str(getattr(profile, 'username', '') or '').strip()
            or performed_by
        )

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model.pk)
        old_mode = locked_model.routing_mode or 'legacy'
        progress = inspect_model_routing_progress(locked_model)
        highest_rank = progress['highest_stage_rank']
        highest_label = progress['highest_reached_stage_label']

        piece_step_targets = {}
        refund_summary = None

        if clean_mode == 'reset_and_refund':
            fg_locked = FinishedGoodsStock.objects.select_for_update(of=('self',)).filter(model=locked_model).first()
            has_sold_stock = bool(fg_locked is not None and int(fg_locked.total_sold_pieces or 0) > 0)
            has_active_inv = InvoiceItem.objects.filter(
                model_item=locked_model, invoice__status=Invoice.STATUS_ACTIVE
            ).exists()
            if has_sold_stock or has_active_inv:
                sold_qty = int(fg_locked.total_sold_pieces or 0) if fg_locked else 0
                raise RoutingValidationError(
                    f'لا يمكن إعادة تصفير وتحويل الموديل ({locked_model.model_code}) لوجود مبيعات نشطة مسجلة'
                    + (f' ({sold_qty} قطعة مباعة)' if sold_qty > 0 else '')
                    + '. يرجى إلغاء فواتير المبيعات النشطة أولاً.'
                )

            refund_summary = refund_model_consumed_inventory(
                locked_model,
                user_name=performed_by,
                reason_note=(
                    f'استرداد تلقائي لخامات الموديل {locked_model.model_code} '
                    f'عند التحويل لخط السير الديناميكي وإعادة البدء من الصفر'
                ),
            )

            # مسح سجلات مراحل التنفيذ القديمة مع الإبقاء على خطة الخامات والإكسسوارات (ModelRequirement / ModelAccessory)
            if fg_locked is not None and int(fg_locked.total_received_pieces or 0) > 0:
                fg_locked.total_received_pieces = 0
                fg_locked.save(update_fields=['total_received_pieces', 'updated_at'])
            WorkshopEvaluation.objects.filter(model=locked_model).delete()
            DozenProductionRun.objects.filter(model=locked_model).delete()
            AssemblyStageRecord.objects.filter(model=locked_model).delete()
            PackagingRequirement.objects.filter(model=locked_model).delete()
            FinishingRecord.objects.filter(model=locked_model).delete()
            SewingDispatch.objects.filter(model=locked_model).delete()
            PrintDispatch.objects.filter(model=locked_model).delete()
            QCRecord.objects.filter(model=locked_model).delete()
            CuttingFabricDisposition.objects.filter(model=locked_model).delete()
            CuttingRecord.objects.filter(model=locked_model).delete()

            locked_model.total_cut_pieces = 0
            locked_model.cut_shirt_pieces = 0
            locked_model.cut_pants_pieces = 0
            locked_model.cut_jacket_pieces = 0
            locked_model.qc_shirt_pieces = 0
            locked_model.qc_pants_pieces = 0
            locked_model.qc_jacket_pieces = 0
            locked_model.count_before_print = 0
            locked_model.count_after_print = 0
            locked_model.count_after_sewing = 0
            locked_model.cut_at = None
            locked_model.cutter_name = None
            locked_model.spreader_name = None
            locked_model.print_house = None
            locked_model.print_expected_date = None
            locked_model.print_cost_per_piece = Decimal('0.00')
            locked_model.sewing_workshop = None
            locked_model.sewing_expected_date = None
            locked_model.sewing_pieces_count = 0
            locked_model.sewing_shirt_workshop = None
            locked_model.sewing_shirt_expected_date = None
            locked_model.sewing_shirt_status = 'ready'
            locked_model.sewing_shirt_pieces = 0
            locked_model.sewing_pants_workshop = None
            locked_model.sewing_pants_expected_date = None
            locked_model.sewing_pants_status = 'ready'
            locked_model.sewing_pants_pieces = 0
            locked_model.part_stages = {}
            locked_model.status = 'مرحلة التصميم'

            for idx, pspec in enumerate(compiled['pieces']):
                first_step_idx = int(pspec['steps'][0]['step_index']) if pspec['steps'] else 1
                piece_step_targets[idx] = first_step_idx

        else:
            # mode == 'preserve_and_place'
            if not isinstance(piece_placements, list) or len(piece_placements) == 0:
                raise RoutingValidationError(
                    'يرجى تحديد المرحلة الحالية لكل قطعة في خط السير الجديد.'
                )

            by_index = {}
            by_name = {}
            for raw_item in piece_placements:
                if not isinstance(raw_item, dict):
                    continue
                raw_step = raw_item.get('target_step_index')
                if raw_step is None:
                    raw_step = raw_item.get('step_index')
                try:
                    target_step_idx = int(raw_step)
                except (TypeError, ValueError):
                    raise RoutingValidationError('رقم الخطوة المستهدفة غير صالح لأحد القطع.')

                p_idx = raw_item.get('piece_index')
                if p_idx is not None and p_idx != '':
                    try:
                        by_index[int(p_idx)] = target_step_idx
                    except (TypeError, ValueError):
                        pass
                p_name = str(
                    raw_item.get('piece_name')
                    or raw_item.get('piece_temp_id_or_name')
                    or raw_item.get('name')
                    or ''
                ).strip().lower()
                if p_name:
                    by_name[p_name] = target_step_idx

            for idx, pspec in enumerate(compiled['pieces']):
                steps_list = pspec['steps']
                if idx in by_index:
                    target_idx = by_index[idx]
                elif pspec['name'].strip().lower() in by_name:
                    target_idx = by_name[pspec['name'].strip().lower()]
                else:
                    raise RoutingValidationError(
                        f'يرجى تحديد المرحلة الحالية للقطعة «{pspec["name"]}».'
                    )

                chosen_step = next(
                    (s for s in steps_list if int(s['step_index']) == target_idx),
                    None,
                )
                if chosen_step is None:
                    raise RoutingValidationError(
                        f'الخطوة #{target_idx} غير موجودة في مسار القطعة «{pspec["name"]}».'
                    )

                step_rank = _stage_rank_for_routing(chosen_step['stage_key'])
                if step_rank > highest_rank:
                    raise RoutingValidationError(
                        f'لا يمكن وضع القطعة «{pspec["name"]}» في مرحلة «{chosen_step["label"]}» '
                        f'لأنها أعلى من أعلى مرحلة وصل إليها الموديل ({highest_label}).'
                    )
                piece_step_targets[idx] = target_idx

        # حفظ المجموعات والقطع والخطوات الجديدة داخل المعاملة الذرية
        ModelRoutingPiece.objects.filter(model_item=locked_model).delete()
        ModelRoutingGroup.objects.filter(model_item=locked_model).delete()

        created_groups = []
        for gspec in compiled['groups']:
            grp = ModelRoutingGroup.objects.create(
                model_item=locked_model,
                name=gspec['name'],
                garment_type=gspec['garment_type'],
                sort_order=gspec['sort_order'],
            )
            created_groups.append(grp)

        placement_summary = []
        created_pieces = []
        total_steps = 0
        for idx, pspec in enumerate(compiled['pieces']):
            grp_obj = created_groups[pspec['group_idx']] if pspec['group_idx'] is not None else None
            steps_list = pspec['steps']
            step_idx = piece_step_targets.get(idx, 1)

            piece_obj = ModelRoutingPiece.objects.create(
                model_item=locked_model,
                group=grp_obj,
                name=pspec['name'],
                sort_order=pspec['sort_order'],
                current_step_index=step_idx,
                canvas_layout=pspec['canvas_layout'],
            )
            created_pieces.append(piece_obj)
            ModelRoutingStep.objects.bulk_create([
                ModelRoutingStep(
                    piece=piece_obj,
                    step_index=st['step_index'],
                    stage_key=st['stage_key'],
                    cycle_number=st['cycle_number'],
                    source_node_id=st['source_node_id'],
                    label=st['label'],
                )
                for st in steps_list
            ])
            total_steps += len(steps_list)
            chosen_step = next((s for s in steps_list if int(s['step_index']) == step_idx), steps_list[0])
            placement_summary.append({
                'piece_name': pspec['name'],
                'group_name': grp_obj.name if grp_obj else '',
                'step_index': step_idx,
                'stage_key': chosen_step['stage_key'],
                'step_label': chosen_step['label'],
            })

        relinked_cuts_count = 0
        if clean_mode == 'preserve_and_place':
            relinked_cuts_count = _relink_legacy_cutting_records_to_routing(
                locked_model,
                created_groups,
                created_pieces,
            )

        locked_model.routing_mode = 'custom'
        locked_model.garment_composition = derived_comp
        locked_model.garment_parts = derived_parts

        if clean_mode == 'preserve_and_place':
            sync_custom_model_status(locked_model, save=False)

        locked_model._skip_timeline_signal = True
        locked_model.save()

        if clean_mode == 'preserve_and_place':
            from .services_pipeline import recompute_model_part_totals
            recompute_model_part_totals(locked_model)

        now_str = timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M')
        if clean_mode == 'reset_and_refund':
            tl_title = 'تحويل الموديل لخط السير الديناميكي (استرداد الخامات وإعادة البدء)'
            tl_notes = (
                f'تم تحويل الموديل {locked_model.model_code} إلى خط السير الديناميكي ({len(compiled["pieces"])} قطعة). '
                f'تم استرداد {refund_summary["fabric_total_quantity"]:g} كجم قماش و{refund_summary["accessories_count"]} إكسسوار للمخازن '
                f'وإعادة كل القطع لمرحلة التصميم.'
            )
            audit_action = 'routing_converted_reset_refund'
            audit_changes = [
                {'field': 'routing_mode', 'label': 'وضع خط السير', 'old': old_mode, 'new': 'custom'},
                {'field': 'conversion_mode', 'label': 'طريقة التحويل', 'old': '—', 'new': 'استرداد الخامات وإعادة البدء'},
                {'field': 'fabric_refunded_kg', 'label': 'القماش المسترد (كجم)', 'old': '0', 'new': str(refund_summary['fabric_total_quantity'])},
                {'field': 'accessories_refunded', 'label': 'الإكسسوارات المستردة', 'old': '0', 'new': str(refund_summary['accessories_count'])},
            ]
        else:
            places_text = '، '.join(
                f"{p['piece_name']}: {p['step_label']}" for p in placement_summary
            )
            tl_title = 'تحويل الموديل لخط السير الديناميكي (الإبقاء على الخامات وتحديد المراحل)'
            tl_notes = (
                f'تم تحويل الموديل {locked_model.model_code} إلى خط السير الديناميكي مع الإبقاء على الخامات '
                f'({places_text}).'
            )
            audit_action = 'routing_converted_preserve_place'
            audit_changes = [
                {'field': 'routing_mode', 'label': 'وضع خط السير', 'old': old_mode, 'new': 'custom'},
                {'field': 'conversion_mode', 'label': 'طريقة التحويل', 'old': '—', 'new': 'الإبقاء على الخامات وتحديد المرحلة'},
                {'field': 'piece_placements', 'label': 'توزيع القطع', 'old': '—', 'new': places_text},
            ]

        ModelTimeline.objects.create(
            model=locked_model,
            stage=locked_model.status,
            title=tl_title,
            notes=tl_notes,
            user=performed_by,
            timestamp_str=now_str,
            details={
                'phase_type': 'routing_conversion',
                'conversion_mode': clean_mode,
                'placements': placement_summary,
                'refund_summary': refund_summary,
                'relinked_cutting_records': relinked_cuts_count,
            },
        )

        log_action(
            request,
            section='التصميم',
            action_type=audit_action,
            target_name=locked_model.model_code,
            details=tl_notes,
            changes=audit_changes,
            user=profile,
            include_sudo=True,
        )
        if request is not None:
            request._audit_already_logged = True

    refreshed = ModelItem.objects.get(pk=locked_model.pk)
    # رصد تعديل/تحويل خط السير لموديل عليه خامات مصروفة أو بقيت فروقات غير مستردة
    try:
        from .services_anomaly import record_material_anomaly
        if clean_mode == 'preserve_and_place' and progress.get('has_consumed_materials'):
            record_material_anomaly(
                anomaly_type='routing_change_with_materials',
                severity='high',
                model_item=refreshed,
                material_type='routing',
                material_id_snapshot=str(refreshed.pk),
                material_name_snapshot=f'تحويل خط سير الموديل {refreshed.model_code} مع إبقاء الخامات',
                before_payload={
                    'target_kind': 'routing',
                    'routing_mode': old_mode,
                    'conversion_mode': clean_mode,
                    'consumed_summary': progress.get('consumed_summary') or {},
                },
                after_payload={
                    'target_kind': 'routing',
                    'routing_mode': 'custom',
                    'conversion_mode': clean_mode,
                    'placements': placement_summary,
                },
                stock_delta=Decimal('0'),
                actor_name=performed_by,
                actor_profile=profile,
            )
        elif clean_mode == 'reset_and_refund' and progress.get('has_consumed_materials'):
            # تحقق مما إذا كانت هناك فروقات خامات غير مستردة بعد التحويل
            post_progress = inspect_model_routing_progress(refreshed)
            rem_summary = post_progress.get('consumed_summary') or {}
            rem_fab = Decimal(str(rem_summary.get('fabric_net_kg') or 0))
            rem_acc = Decimal(str(rem_summary.get('accessories_net_qty') or 0))
            if rem_fab > 0 or rem_acc > 0:
                record_material_anomaly(
                    anomaly_type='routing_change_with_materials',
                    severity='critical',
                    model_item=refreshed,
                    material_type='routing',
                    material_id_snapshot=str(refreshed.pk),
                    material_name_snapshot=f'فروقات خامات غير مستردة بعد تصفير خط سير {refreshed.model_code}',
                    before_payload={
                        'target_kind': 'routing',
                        'routing_mode': old_mode,
                        'conversion_mode': clean_mode,
                        'consumed_summary': progress.get('consumed_summary') or {},
                    },
                    after_payload={
                        'target_kind': 'routing',
                        'routing_mode': 'custom',
                        'conversion_mode': clean_mode,
                        'remaining_unrefunded': rem_summary,
                    },
                    stock_delta=-(rem_fab + rem_acc),
                    actor_name=performed_by,
                    actor_profile=profile,
                )
    except Exception:
        pass

    result = serialize_model_routing(refreshed)
    result['conversion_mode'] = clean_mode
    if refund_summary is not None:
        result['refund_summary'] = refund_summary
    return result
