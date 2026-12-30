from .views_common import *
from .views_common import _truthy_permission_keys, _accessory_price_snapshot, _safe_actor_user
from .models_production import ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep
from .services_routing import (
    QC_STAGE_TO_ROUTING_KEY,
    ROUTING_STAGE_ORDER_MAP,
    advance_custom_model_pieces_at_stage,
    advance_routing_group_stage,
    advance_routing_piece,
    get_piece_current_step,
    get_piece_ordered_steps,
    get_routing_group_expected_quantity,
    get_routing_piece_expected_quantity,
    sync_custom_model_status,
)
from .services_tasks import (
    ModelStageBlockedError,
    assert_model_not_blocked_for_stage,
    stage_blocked_response,
)
from .storage_r2 import clean_public_image_url, thumb_url_for_image_url

logger = logging.getLogger(__name__)


def _parse_optional_pos_int(raw_val):
    if raw_val in (None, ''):
        return None
    if isinstance(raw_val, bool):
        raise ValueError('قيمة المعرف الرقمي غير صالحة')
    try:
        val = int(raw_val)
    except (TypeError, ValueError):
        raise ValueError('قيمة المعرف الرقمي غير صالحة')
    if val <= 0:
        raise ValueError('قيمة المعرف الرقمي يجب أن تكون موجبة')
    return val


def _part_type_for_routing_piece(piece: ModelRoutingPiece) -> str:
    """يرجع مفتاح part_type المتوافق مع legacy لقطعة خط السير (للتوافق مع السجلات القديمة)."""
    if piece.group_id:
        grp = ModelRoutingGroup.objects.filter(pk=piece.group_id).only('garment_type', 'name').first()
        if grp:
            if grp.garment_type in PART_TYPE_KEYS:
                return grp.garment_type
            return normalize_part_key(grp.name)
    return normalize_part_key(piece.name)


def _refetch_model_for_serializer(model_pk: int) -> ModelItem:
    return (
        ModelItem.objects.select_related('factory')
        .prefetch_related(
            'timeline', 'accessories', 'requirements', 'requirements__color',
            'routing_groups', 'routing_pieces', 'routing_pieces__steps',
            'cutting_records', 'qc_records', 'dispatches', 'sewing_dispatches',
        )
        .get(pk=model_pk)
    )


class CuttingRecordViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'cutting'
    queryset = CuttingRecord.objects.select_related('model', 'routing_group', 'routing_piece').prefetch_related('color_layers').all()
    serializer_class = CuttingRecordSerializer

    def create(self, request, *args, **kwargs):
        data = request.data
        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        profile = getattr(request, 'user_profile', None)
        can_cutting_notes = True if not profile else profile.has_perm('can_add_cutting_notes')

        spreader = (data.get('spreader_name') or data.get('spreaderName') or '').strip()
        cutter = (data.get('cutter_name') or data.get('cutterName') or '').strip()
        raw_layers = data.get('color_layers') or data.get('colorLayers') or []

        # Aggregate layers and build color summary from color_layers
        parsed_layers = []
        try:
            if isinstance(raw_layers, list) and len(raw_layers) > 0:
                for item in raw_layers:
                    if not isinstance(item, dict):
                        continue
                    c_name = (item.get('color_name') or item.get('colorName') or '').strip()
                    raw_lc = item.get('layers_count') if 'layers_count' in item else item.get('layersCount')
                    raw_lw = item.get('layer_weight') if 'layer_weight' in item else item.get('layerWeight')
                    raw_lp = item.get('pieces_count') if 'pieces_count' in item else item.get('piecesCount')
                    l_count = int(parse_finite_float(raw_lc, 'عدد الراقات', default=0.0, minimum=0.0))
                    l_weight = parse_finite_float(raw_lw, 'وزن الراق', default=0.0, minimum=0.0)
                    l_pieces = int(parse_finite_float(raw_lp, 'عدد القطع', default=0.0, minimum=0.0))
                    l_shade = (item.get('shade_degree') or item.get('shadeDegree') or '').strip()
                    l_notes = (item.get('notes') or '').strip()
                    if c_name and l_count > 0:
                        parsed_layers.append({
                            'id': item.get('id') or item.get('client_id'),
                            'color_name': c_name,
                            'layers_count': l_count,
                            'layer_weight': l_weight,
                            'pieces_count': l_pieces,
                            'shade_degree': l_shade,
                            'notes': l_notes,
                        })

            total_layers_from_items = sum(item['layers_count'] for item in parsed_layers)

            if parsed_layers:
                layers = total_layers_from_items
            else:
                raw_layers_count = data.get('layers_count') if 'layers_count' in data else data.get('layersCount')
                layers = int(parse_finite_float(raw_layers_count, 'عدد الراقات', default=0.0, minimum=0.0))
            raw_ppl = data.get('pieces_per_layer') if 'pieces_per_layer' in data else data.get('piecesPerLayer')
            pieces_per_layer = int(parse_finite_float(raw_ppl, 'عدد القطع في الراق', default=0.0, minimum=0.0))
            raw_weight = None
            for w_key in ('layer_weight', 'layerWeight', 'weight_per_layer', 'weightPerLayer'):
                if w_key in data:
                    raw_weight = data.get(w_key)
                    break
            weight = parse_finite_float(
                raw_weight,
                'وزن الطبقة',
                default=0.0,
                minimum=0.0,
            )

            # Automatically calculate cut pieces = layers * pieces_per_layer (fallback to pieces_count if legacy)
            if pieces_per_layer > 0 and layers > 0:
                pieces = layers * pieces_per_layer
            else:
                raw_pc = data.get('pieces_count') if 'pieces_count' in data else data.get('piecesCount')
                pieces = int(parse_finite_float(raw_pc, 'عدد القطع', default=0.0, minimum=0.0))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if parsed_layers:
            color_name = ' + '.join(f"{item['color_name']} ({item['layers_count']} راق)" for item in parsed_layers)
        else:
            color_name = (data.get('color_name') or data.get('colorName') or data.get('fabric_color') or '').strip()

        shade = (data.get('shade_degree') or data.get('shadeDegree') or '').strip()
        notes = (data.get('notes') or '').strip() if can_cutting_notes else ''
        now_str = data.get('created_at') or timezone.now().strftime('%Y-%m-%d %H:%M')

        raw_rg_id = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp_id = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        try:
            routing_group_id = _parse_optional_pos_int(raw_rg_id)
            routing_piece_id = _parse_optional_pos_int(raw_rp_id)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        routing_group = None
        routing_piece = None
        if routing_group_id is not None:
            routing_group = ModelRoutingGroup.objects.filter(pk=routing_group_id, model_item=model).first()
            if not routing_group:
                return Response({'detail': 'مجموعة خط السير المحددة غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
        elif routing_piece_id is not None:
            routing_piece = ModelRoutingPiece.objects.filter(pk=routing_piece_id, model_item=model).first()
            if not routing_piece:
                return Response({'detail': 'قطعة خط السير المحددة غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
            if routing_piece.group_id:
                routing_group = ModelRoutingGroup.objects.filter(pk=routing_piece.group_id, model_item=model).first()
                routing_piece = None

        if (model.routing_mode or 'legacy') == 'custom' and (routing_group or routing_piece):
            part_type = (routing_group.name if routing_group else routing_piece.name).strip()[:100] or 'shirt'
        else:
            part_type = normalize_part_key(data.get('part_type') or data.get('partType') or 'shirt')

        try:
            assert_model_not_blocked_for_stage(
                model,
                'cutting',
                routing_piece_id=routing_piece.pk if routing_piece is not None else None,
                routing_group_id=routing_group.pk if routing_group is not None else None,
            )
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        # فرشة "قصة / جزء فرعي": تُستهلك قماشها وتُحسب أوزانها فقط ولا تُجمع على عدد القطع.
        is_sub_cut = bool(data.get('is_sub_cut') if 'is_sub_cut' in data else data.get('isSubCut', False))
        sub_cut_label = (data.get('sub_cut_label') or data.get('subCutLabel') or '').strip()[:150]
        if is_sub_cut and not sub_cut_label:
            sub_cut_label = 'قصة ' + {'shirt': 'تيشرت', 'pants': 'بنطلون', 'jacket': 'جاكيت', 'single': 'قطعة'}.get(part_type, part_type or 'فرعية')

        req_client_id = data.get('id') or data.get('client_id') or data.get('request_id')
        with transaction.atomic():
            # اقفل سجل الموديل أولاً ثم احسب رقم الفرشة، حتى لا تحصل فرشتان
            # متزامنتان على نفس الرقم (Race Condition). نستخدم أكبر رقم موجود + 1
            # (وليس عدد السجلات) حتى لا يتكرر رقم فرشة بعد حذف إحدى الفرشات.
            model = ModelItem.objects.select_for_update().get(pk=model.pk)
            if req_client_id:
                existing_rec = CuttingRecord.objects.filter(client_id=str(req_client_id)).first()
                if existing_rec:
                    return Response(
                        CuttingRecordSerializer(existing_rec, context={'request': request}).data,
                        status=status.HTTP_200_OK,
                    )
            last_spread_num = (
                CuttingRecord.objects.filter(model=model)
                .order_by('-spread_number')
                .values_list('spread_number', flat=True)
                .first()
            ) or 0
            # توليد رقم الفرشة تلقائياً على الباك إند داخل قفل الموديل لمنع أي تكرار أو تعارض.
            spread_num = int(last_spread_num) + 1
            rec = CuttingRecord.objects.create(
                client_id=req_client_id,
                model=model,
                spread_number=spread_num,
                part_type=part_type,
                routing_group=routing_group,
                routing_piece=routing_piece,
                is_sub_cut=is_sub_cut,
                sub_cut_label=sub_cut_label,
                spreader_name=spreader,
                cutter_name=cutter,
                fabric_color=color_name,
                layers_count=layers,
                pieces_per_layer=pieces_per_layer,
                layer_weight=weight,
                pieces_count=pieces,
                shade_degree=shade,
                notes=notes,
                created_at_str=now_str,
            )

            for item in parsed_layers:
                item_pcs = item['layers_count'] * pieces_per_layer if pieces_per_layer > 0 else item['pieces_count']
                CuttingSpreadLayer.objects.create(
                    client_id=item.get('id'),
                    spread=rec,
                    color_name=item['color_name'],
                    layers_count=item['layers_count'],
                    layer_weight=item['layer_weight'] if item['layer_weight'] > 0 else weight,
                    pieces_count=item_pcs,
                    shade_degree=item['shade_degree'],
                    notes=item['notes'],
                )

            if cutter:
                model.cutter_name = cutter
            if spreader:
                model.spreader_name = spreader
            model._skip_timeline_signal = True
            model.save()
            # Recompute per-part totals from the records (never blindly sum parts together)
            recompute_model_part_totals(model)

            tl_notes = f"فرشة رقم #{spread_num} | الفَرّاش: {spreader or '-'} | المقصدار: {cutter or '-'} | الألوان والراقات: {color_name} | إجمالي الراقات: {layers} | عدد القطع في الراق: {pieces_per_layer} | إجمالي وزن الراق: {weight} كجم | القطع المقصوصة: {pieces}"
            if is_sub_cut:
                prefix = f"🧩 قصة / جزء فرعي: {sub_cut_label or 'بدون اسم'} | تُحسب قماشاً ووزناً فقط ولا تُجمع على عدد القطع | "
                tl_notes = prefix + tl_notes
            if shade:
                tl_notes += f" | درجة الصبغة: {shade}"
            if notes:
                tl_notes += f" | ملاحظات: {notes}"

            tl_title = (
                f"تسجيل قصة فرعية #{spread_num} ({sub_cut_label or 'بدون اسم'}) — {pieces} قطعة (لا تُجمع على العدد)"
                if is_sub_cut
                else f"تسجيل فرشة قص #{spread_num} ({pieces} قطعة)"
            )
            ModelTimeline.objects.create(
                model=model,
                stage='في القص',
                title=tl_title,
                notes=tl_notes,
                user=cutter or spreader or 'مسؤول القص',
                timestamp_str=now_str,
                details={
                    'phase_type': 'cutting',
                    'record_id': get_ext_id(rec),
                    'spread_number': spread_num,
                    'spreader_name': spreader,
                    'cutter_name': cutter,
                    'color_name': color_name,
                    'color_layers': parsed_layers,
                    'layers_count': layers,
                    'pieces_per_layer': pieces_per_layer,
                    'layer_weight': weight,
                    'pieces_count': pieces,
                    'is_sub_cut': is_sub_cut,
                    'sub_cut_label': sub_cut_label,
                    'total_cut_pieces_so_far': model.total_cut_pieces,
                    'shade_degree': shade,
                    'worker_notes': notes,
                    'operator_name': cutter or spreader,
                }
            )

        rec_refreshed = CuttingRecord.objects.select_related('model', 'routing_group', 'routing_piece').prefetch_related('color_layers').get(pk=rec.pk)
        return Response(CuttingRecordSerializer(rec_refreshed).data, status=status.HTTP_201_CREATED)

    # --- تعديل / حذف الفرشة (يشمل تحويلها بين "قطعة أساسية" و"قصة فرعية") ---
    def update(self, request, *args, **kwargs):
        return self._update_record(request)

    def partial_update(self, request, *args, **kwargs):
        return self._update_record(request)

    def _update_record(self, request):
        rec = self.get_object()
        data = request.data or {}

        def has(*keys):
            return any(key in data for key in keys)

        def val(*keys):
            for key in keys:
                if key in data:
                    return data.get(key)
            return None

        def to_int(value, default=0, minimum=0):
            try:
                return max(minimum, int(value if value is not None else default))
            except (TypeError, ValueError):
                return default

        def to_float(value, default=0.0, minimum=0.0):
            try:
                return max(minimum, float(value if value is not None else default))
            except (TypeError, ValueError):
                return default

        profile = getattr(request, 'user_profile', None)
        can_cutting_notes = True if not profile else profile.has_perm('can_add_cutting_notes')
        anomaly_info = None

        with transaction.atomic():
            # نقفل سجل الفرشة والموديل معاً حتى لا تتصادم عمليات التعديل/الحذف
            # المتزامنة مع إعادة حساب مجاميع القص.
            rec = CuttingRecord.objects.select_for_update(of=('self',)).select_related('model').get(pk=rec.pk)
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=rec.model_id)
            rec.model = model
            before_spread_snapshot = {
                'target_kind': 'cutting_record',
                'action': 'update',
                'cutting_record_id': rec.pk,
                'spread_number': rec.spread_number,
                'part_type': rec.part_type,
                'fabric_color': rec.fabric_color or '',
                'layers_count': int(rec.layers_count or 0),
                'pieces_per_layer': int(rec.pieces_per_layer or 0),
                'layer_weight': round(float(rec.layer_weight or 0), 3),
                'pieces_count': int(rec.pieces_count or 0),
                'unit': 'كجم',
            }

            if has('routing_group_id', 'routingGroupId', 'routing_piece_id', 'routingPieceId'):
                raw_rg = val('routing_group_id', 'routingGroupId')
                raw_rp = val('routing_piece_id', 'routingPieceId')
                try:
                    rg_id = _parse_optional_pos_int(raw_rg)
                    rp_id = _parse_optional_pos_int(raw_rp)
                except ValueError as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
                if rg_id is not None:
                    grp = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
                    if not grp:
                        return Response({'detail': 'مجموعة خط السير غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                    rec.routing_group = grp
                    rec.routing_piece = None
                    if (model.routing_mode or 'legacy') == 'custom':
                        rec.part_type = grp.name[:100]
                elif rp_id is not None:
                    pc = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
                    if not pc:
                        return Response({'detail': 'قطعة خط السير غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                    rec.routing_group = None
                    rec.routing_piece = pc
                    if (model.routing_mode or 'legacy') == 'custom':
                        rec.part_type = pc.name[:100]
            elif has('part_type', 'partType'):
                if (model.routing_mode or 'legacy') == 'custom' and (rec.routing_group_id or rec.routing_piece_id):
                    rec.part_type = str(val('part_type', 'partType') or rec.part_type or 'shirt').strip()[:100]
                else:
                    rec.part_type = normalize_part_key(val('part_type', 'partType') or 'shirt')
            if has('spread_number', 'spreadNumber'):
                rec.spread_number = to_int(
                    val('spread_number', 'spreadNumber'), default=1, minimum=1
                )
            if has('spreader_name', 'spreaderName'):
                rec.spreader_name = str(val('spreader_name', 'spreaderName') or '').strip()[:150]
            if has('cutter_name', 'cutterName'):
                rec.cutter_name = str(val('cutter_name', 'cutterName') or '').strip()[:150]
            if has('pieces_per_layer', 'piecesPerLayer'):
                rec.pieces_per_layer = to_int(
                    val('pieces_per_layer', 'piecesPerLayer'), default=0, minimum=0
                )
            weight_updated = has('layer_weight', 'layerWeight', 'weight_per_layer', 'weightPerLayer')
            if weight_updated:
                rec.layer_weight = to_float(
                    val('layer_weight', 'layerWeight', 'weight_per_layer', 'weightPerLayer'),
                    default=0.0,
                    minimum=0.0,
                )
            if has('shade_degree', 'shadeDegree'):
                rec.shade_degree = str(val('shade_degree', 'shadeDegree') or '').strip()[:100]
            if has('notes') and can_cutting_notes:
                rec.notes = str(data.get('notes') or '').strip()
            if has('is_sub_cut', 'isSubCut'):
                raw_sub_cut = val('is_sub_cut', 'isSubCut')
                if isinstance(raw_sub_cut, str):
                    rec.is_sub_cut = raw_sub_cut.strip().lower() in ('1', 'true', 'yes', 'on')
                else:
                    rec.is_sub_cut = bool(raw_sub_cut)
            if has('sub_cut_label', 'subCutLabel'):
                rec.sub_cut_label = str(val('sub_cut_label', 'subCutLabel') or '').strip()[:150]

            # استبدال ألوان/راقات الفرشة بالكامل عند إرسال قائمة color_layers.
            raw_layers = data.get('color_layers') if 'color_layers' in data else data.get('colorLayers')
            if isinstance(raw_layers, list):
                parsed_layers = []
                for item in raw_layers:
                    if not isinstance(item, dict):
                        continue
                    c_name = str(item.get('color_name') or item.get('colorName') or '').strip()
                    l_count = to_int(
                        item.get('layers_count')
                        if 'layers_count' in item
                        else item.get('layersCount'),
                        default=0,
                        minimum=0,
                    )
                    raw_item_w = None
                    for iw_key in ('layer_weight', 'layerWeight', 'weight_per_layer', 'weightPerLayer'):
                        if iw_key in item:
                            raw_item_w = item.get(iw_key)
                            break
                    l_weight = to_float(raw_item_w, default=0.0, minimum=0.0)
                    if c_name and l_count > 0:
                        parsed_layers.append({
                            'id': item.get('id') or item.get('client_id'),
                            'color_name': c_name,
                            'layers_count': l_count,
                            'layer_weight': l_weight,
                            'shade_degree': str(
                                item.get('shade_degree') or item.get('shadeDegree') or ''
                            ).strip(),
                            'notes': str(item.get('notes') or '').strip(),
                        })

                rec.color_layers.all().delete()
                for item in parsed_layers:
                    item_pcs = (
                        item['layers_count'] * rec.pieces_per_layer
                        if rec.pieces_per_layer > 0
                        else 0
                    )
                    eff_layer_weight = rec.layer_weight if rec.layer_weight > 0 else item['layer_weight']
                    CuttingSpreadLayer.objects.create(
                        client_id=item.get('id'),
                        spread=rec,
                        color_name=item['color_name'],
                        layers_count=item['layers_count'],
                        layer_weight=eff_layer_weight,
                        pieces_count=item_pcs,
                        shade_degree=item['shade_degree'],
                        notes=item['notes'],
                    )

                rec.layers_count = sum(item['layers_count'] for item in parsed_layers)
                rec.fabric_color = ' + '.join(
                    f"{item['color_name']} ({item['layers_count']} راق)"
                    for item in parsed_layers
                )[:255]
            else:
                if has('fabric_color', 'color_name', 'colorName'):
                    rec.fabric_color = str(
                        val('fabric_color', 'color_name', 'colorName') or ''
                    ).strip()[:255]
                if has('layers_count', 'layersCount'):
                    rec.layers_count = to_int(
                        val('layers_count', 'layersCount'), default=0, minimum=0
                    )
                # Keep child CuttingSpreadLayer rows in exact sync on partial updates
                # so actual_cut_kg never reads stale denormalized layer_weight/layers_count.
                existing_layers = list(rec.color_layers.select_for_update(of=('self',)).all())
                if existing_layers:
                    if weight_updated:
                        rec.color_layers.all().update(layer_weight=rec.layer_weight)
                    if has('layers_count', 'layersCount') and len(existing_layers) == 1:
                        only_layer = existing_layers[0]
                        only_layer.layers_count = rec.layers_count
                        only_layer.layer_weight = rec.layer_weight
                        if rec.pieces_per_layer > 0:
                            only_layer.pieces_count = rec.layers_count * rec.pieces_per_layer
                        only_layer.save(update_fields=['layers_count', 'layer_weight', 'pieces_count'])
                    elif has('pieces_per_layer', 'piecesPerLayer') and rec.pieces_per_layer > 0:
                        for lay in existing_layers:
                            lay.pieces_count = int(lay.layers_count or 0) * rec.pieces_per_layer
                            lay.save(update_fields=['pieces_count'])

            # إعادة حساب القطع المقصوصة تلقائياً = عدد الراقات × القطع في الراق.
            if rec.pieces_per_layer > 0 and rec.layers_count > 0:
                rec.pieces_count = rec.layers_count * rec.pieces_per_layer
            elif has('pieces_count', 'piecesCount'):
                rec.pieces_count = to_int(
                    val('pieces_count', 'piecesCount'), default=0, minimum=0
                )

            if rec.is_sub_cut and not rec.sub_cut_label:
                rec.sub_cut_label = 'قصة ' + {
                    'shirt': 'تيشرت', 'pants': 'بنطلون', 'jacket': 'جاكيت', 'single': 'قطعة',
                }.get(rec.part_type, 'فرعية')

            rec.save()

            # مزامنة اسم المقصدار/الفَرّاش على بطاقة الموديل.
            if rec.cutter_name:
                model.cutter_name = rec.cutter_name
            if rec.spreader_name:
                model.spreader_name = rec.spreader_name
            model._skip_timeline_signal = True
            model.save()
            recompute_model_part_totals(model)

            after_spread_snapshot = {
                'target_kind': 'cutting_record',
                'action': 'update',
                'cutting_record_id': rec.pk,
                'spread_number': rec.spread_number,
                'part_type': rec.part_type,
                'fabric_color': rec.fabric_color or '',
                'layers_count': int(rec.layers_count or 0),
                'pieces_per_layer': int(rec.pieces_per_layer or 0),
                'layer_weight': round(float(rec.layer_weight or 0), 3),
                'pieces_count': int(rec.pieces_count or 0),
                'unit': 'كجم',
            }
            changed_spread = (
                abs(after_spread_snapshot['layer_weight'] - before_spread_snapshot['layer_weight']) > 1e-6
                or after_spread_snapshot['layers_count'] != before_spread_snapshot['layers_count']
                or after_spread_snapshot['pieces_count'] != before_spread_snapshot['pieces_count']
                or after_spread_snapshot['fabric_color'] != before_spread_snapshot['fabric_color']
            )
            if changed_spread:
                passed_cutting = model.status not in ('مرحلة التصميم', 'تصميم', 'في القص', 'جاري القص')
                anomaly_info = {
                    'anomaly_type': 'post_cutting_fabric_edit',
                    'severity': 'critical' if passed_cutting else 'high',
                    'model_item': model,
                    'material_type': 'fabric',
                    'material_id_snapshot': str(rec.pk),
                    'material_name_snapshot': f"فرشة قص #{rec.spread_number} — {rec.fabric_color or rec.part_type}",
                    'before_payload': before_spread_snapshot,
                    'after_payload': after_spread_snapshot,
                    'stock_delta': Decimal('0'),
                }

        if anomaly_info:
            from .services_anomaly import record_material_anomaly
            record_material_anomaly(
                actor_profile=profile,
                **anomaly_info,
            )

        rec = CuttingRecord.objects.select_related('model', 'routing_group', 'routing_piece').prefetch_related('color_layers').get(pk=rec.pk)
        return Response(CuttingRecordSerializer(rec, context={'request': request}).data, status=status.HTTP_200_OK)

    def destroy(self, request, *args, **kwargs):
        rec = self.get_object()
        model_id = rec.model_id
        spread_number = rec.spread_number
        profile = getattr(request, 'user_profile', None)
        before_spread_snapshot = {
            'target_kind': 'cutting_record',
            'action': 'delete',
            'cutting_record_id': rec.pk,
            'spread_number': rec.spread_number,
            'part_type': rec.part_type,
            'fabric_color': rec.fabric_color or '',
            'layers_count': int(rec.layers_count or 0),
            'pieces_per_layer': int(rec.pieces_per_layer or 0),
            'layer_weight': round(float(rec.layer_weight or 0), 3),
            'pieces_count': int(rec.pieces_count or 0),
            'spreader_name': rec.spreader_name or '',
            'cutter_name': rec.cutter_name or '',
            'notes': rec.notes or '',
            'unit': 'كجم',
        }
        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=model_id)
            passed_cutting = model.status not in ('مرحلة التصميم', 'تصميم', 'في القص', 'جاري القص')
            rec.delete()
            model._skip_timeline_signal = True
            recompute_model_part_totals(model)
        from .services_anomaly import record_material_anomaly
        record_material_anomaly(
            anomaly_type='post_cutting_fabric_edit',
            severity='critical' if passed_cutting else 'high',
            model_item=model,
            material_type='fabric',
            material_id_snapshot=str(before_spread_snapshot['cutting_record_id']),
            material_name_snapshot=f"حذف فرشة قص #{spread_number} — {before_spread_snapshot['fabric_color'] or before_spread_snapshot['part_type']}",
            before_payload=before_spread_snapshot,
            after_payload={
                'target_kind': 'cutting_record',
                'action': 'delete',
                'cutting_record_id': before_spread_snapshot['cutting_record_id'],
                'spread_number': spread_number,
                'layer_weight': 0.0,
                'layers_count': 0,
                'pieces_count': 0,
                'unit': 'كجم',
            },
            stock_delta=Decimal('0'),
            actor_profile=profile,
        )
        return Response(
            {'detail': f'تم حذف فرشة القص #{spread_number} وإعادة حساب أعداد القطع'},
            status=status.HTTP_200_OK,
        )


class QCRecordViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'qc'
    queryset = QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group').all()
    serializer_class = QCRecordSerializer

    @staticmethod
    def _resolve_routing_qc_target(model, data, stage):
        raw_rg_id = data.get('routing_group_id') if 'routing_group_id' in data else data.get('routingGroupId')
        raw_rp_id = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        raw_step_idx = data.get('routing_step_index') if 'routing_step_index' in data else data.get('routingStepIndex')
        raw_cycle = data.get('cycle_number') if 'cycle_number' in data else data.get('cycleNumber')

        rg_id = _parse_optional_pos_int(raw_rg_id)
        rp_id = _parse_optional_pos_int(raw_rp_id)
        step_idx = _parse_optional_pos_int(raw_step_idx)
        cycle_num = _parse_optional_pos_int(raw_cycle)

        routing_group = None
        routing_piece = None

        if rg_id is not None:
            routing_group = ModelRoutingGroup.objects.filter(pk=rg_id, model_item=model).first()
            if not routing_group:
                raise ValueError('مجموعة خط السير المحددة غير موجودة لهذا الموديل.')
            grp_pieces = list(
                ModelRoutingPiece.objects.filter(model_item=model, group_id=routing_group.pk)
                .prefetch_related('steps')
                .order_by('sort_order', 'id')
            )
            if not grp_pieces:
                raise ValueError('المجموعة المحددة لا تحتوي على قطع في خط السير.')
            required_stage_key = QC_STAGE_TO_ROUTING_KEY.get(stage, stage)
            if rp_id is not None:
                routing_piece = next((p for p in grp_pieces if p.pk == rp_id), None)
            if routing_piece is None:
                # نختار أول قطعة في المجموعة تقف حالياً على هذه المرحلة، وإلا أول قطعة بالمجموعة
                routing_piece = next(
                    (
                        p for p in grp_pieces
                        if (st := get_piece_current_step(p)) is not None and st.stage_key == required_stage_key
                    ),
                    grp_pieces[0],
                )
        elif rp_id is not None:
            routing_piece = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
            if not routing_piece:
                raise ValueError('قطعة خط السير المحددة غير موجودة لهذا الموديل.')
            if stage == 'after_sewing' and routing_piece.group_id:
                routing_group = ModelRoutingGroup.objects.filter(
                    pk=routing_piece.group_id, model_item=model
                ).first()
        else:
            return None, None, 1, None

        steps = get_piece_ordered_steps(routing_piece)
        required_stage_key = QC_STAGE_TO_ROUTING_KEY.get(stage, stage)
        matched_step = None
        if step_idx is not None:
            matched_step = next((s for s in steps if int(s.step_index) == step_idx), None)
        else:
            cur_step = get_piece_current_step(routing_piece, steps=steps)
            if cur_step is not None and cur_step.stage_key == required_stage_key:
                matched_step = cur_step
            else:
                # البحث عن آخر خطوة مطابقة لمرحلة الفرز تم الوصول إليها
                cur_idx = int(routing_piece.current_step_index or 1)
                candidates = [
                    s for s in steps
                    if s.stage_key == required_stage_key and int(s.step_index) <= cur_idx
                ]
                if candidates:
                    matched_step = candidates[-1]
                else:
                    matched_step = next((s for s in steps if s.stage_key == required_stage_key), None)

        resolved_step_idx = int(matched_step.step_index) if matched_step is not None else (step_idx or int(routing_piece.current_step_index or 1))
        resolved_cycle = int(cycle_num if cycle_num is not None else (matched_step.cycle_number if matched_step is not None else 1))
        return routing_piece, resolved_step_idx, max(1, resolved_cycle), routing_group

    def create(self, request, *args, **kwargs):
        data = request.data if isinstance(request.data, dict) else {}
        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        stage = str(data.get('stage') or 'before_print').strip() or 'before_print'
        raw_notes = str(data.get('defect_notes') or data.get('defectNotes') or data.get('notes') or '').strip()

        profile = getattr(request, 'user_profile', None)
        can_write_notes = True
        if profile:
            if stage == 'before_print' and not profile.has_perm('can_add_qc_before_print_notes'):
                can_write_notes = False
            elif stage in ('after_print', 'after_sewing') and not profile.has_perm('can_add_qc_after_print_notes'):
                can_write_notes = False
        if not can_write_notes:
            raw_notes = ''

        raw_good = data.get('good_qty')
        if raw_good is None or raw_good == '':
            raw_good = data.get('goodQty')
        if raw_good is None or raw_good == '':
            raw_good = data.get('counted_pieces')
        raw_defect = data.get('defect_qty')
        if raw_defect is None or raw_defect == '':
            raw_defect = data.get('defectQty')
        if raw_defect is None or raw_defect == '':
            raw_defect = data.get('defect_pieces')

        try:
            routing_piece, routing_step_index, cycle_number, routing_group = self._resolve_routing_qc_target(model, data, stage)
            good_qty = parse_qc_nonneg_int(raw_good, 'عدد القطع السليمة', default=0)
            defect_qty = parse_qc_nonneg_int(raw_defect, 'عدد القطع التالفة', default=0)
            if stage == 'after_sewing' and routing_group is not None:
                default_pieces_cut = get_routing_group_expected_quantity(routing_group, 'qc_after_sewing')
            elif routing_piece is not None:
                default_pieces_cut = get_routing_piece_expected_quantity(routing_piece, routing_step_index)
            else:
                default_pieces_cut = int(model.total_cut_pieces or 0)
            pieces_cut_ref = parse_qc_nonneg_int(
                data.get('pieces_cut'),
                'عدد القطع المقصوصة',
                default=default_pieces_cut,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        inspector = str(data.get('inspector_name') or 'مراقب الجودة').strip() or 'مراقب الجودة'
        now_str = str(data.get('created_at') or timezone.now().strftime('%Y-%m-%d %H:%M')).strip()
        color_name = str(data.get('color_name') or data.get('colorName') or '').strip()
        size_val = str(data.get('size') or '').strip()
        if routing_piece is not None:
            part_type = _part_type_for_routing_piece(routing_piece)
        else:
            model_default_part = (get_model_parts(model) or ['shirt'])[0]
            part_type = normalize_part_key(data.get('part_type') or data.get('partType') or model_default_part)

        advance_flag = parse_bool_flag(
            data.get('advance_stage') if 'advance_stage' in data else (
                data.get('advanceStage') if 'advanceStage' in data else data.get('approve')
            ),
            default=False,
        )

        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update().get(pk=model.pk)
                qc_gate_stage = QC_STAGE_TO_ROUTING_KEY.get(stage, stage)
                qc_gate_step_id = None
                if routing_piece is not None:
                    matched_qc_step = ModelRoutingStep.objects.filter(
                        piece_id=routing_piece.pk,
                        step_index=routing_step_index,
                    ).only('id').first()
                    qc_gate_step_id = matched_qc_step.pk if matched_qc_step else None
                assert_model_not_blocked_for_stage(
                    model,
                    qc_gate_stage,
                    routing_step_id=qc_gate_step_id,
                    routing_piece_id=routing_piece.pk if routing_piece is not None else None,
                    routing_group_id=routing_group.pk if routing_group is not None else None,
                )
                prev_stages = dict(model.part_stages) if isinstance(model.part_stages, dict) else {}
                validate_qc_stage_progression(
                    model,
                    stage,
                    [part_type],
                    routing_piece=routing_piece,
                    routing_step_index=routing_step_index,
                )

                rec = upsert_qc_record(
                    model,
                    stage=stage,
                    part_type=part_type,
                    color_name=color_name,
                    size=size_val,
                    pieces_cut=pieces_cut_ref,
                    good_qty=good_qty,
                    defect_qty=defect_qty,
                    notes=raw_notes,
                    can_write_notes=can_write_notes,
                    checked_by=inspector,
                    created_at_str=now_str,
                    client_id=data.get('id') or data.get('client_id'),
                    routing_piece=routing_piece,
                    routing_step_index=routing_step_index,
                    cycle_number=cycle_number,
                )

                if advance_flag and routing_piece is not None and (model.routing_mode or 'legacy') == 'custom':
                    if stage == 'after_sewing' and routing_group is not None:
                        advance_routing_group_stage(model, routing_group.pk, 'qc_after_sewing')
                    else:
                        advance_routing_piece(
                            routing_piece,
                            QC_STAGE_TO_ROUTING_KEY.get(stage, stage),
                            completed_step_index=routing_step_index,
                        )
                    sync_custom_model_status(model, save=True)

                model._skip_timeline_signal = True
                if (model.part_stages or {}) != prev_stages:
                    model.save(update_fields=['part_stages', 'updated_at'])
                recompute_model_part_totals(model)
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        except (ValueError, ValidationError, IntegrityError) as exc:
            return Response(
                {'detail': format_validation_error(exc, 'تعذر حفظ سجل الفرز')},
                status=status.HTTP_400_BAD_REQUEST,
            )

        rec = QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group').get(pk=rec.pk)
        return Response(QCRecordSerializer(rec).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=instance.model_id)
            serializer = self.get_serializer(instance, data=request.data, partial=partial)
            serializer.is_valid(raise_exception=True)
            self.perform_update(serializer)
            recompute_model_part_totals(model)
        return Response(serializer.data)

    def partial_update(self, request, *args, **kwargs):
        kwargs['partial'] = True
        return self.update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=instance.model_id)
            self.perform_destroy(instance)
            recompute_model_part_totals(model)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def save_matrix(self, request):
        """
        Bulk save/upsert QC matrix records (Color x Size) for a given model and stage.
        """
        data = request.data if isinstance(request.data, dict) else {}
        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        stage = str(data.get('stage') or 'before_print').strip() or 'before_print'
        entries = data.get('matrix_entries')
        if entries is None:
            entries = data.get('matrixEntries')
        if entries is None:
            entries = []
        if not isinstance(entries, list):
            return Response(
                {'detail': 'صيغة بيانات مصفوفة الفرز غير صالحة'},
                status=status.HTTP_400_BAD_REQUEST,
            )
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

        inspector = str(data.get('inspector_name') or data.get('user_name') or 'مراقب الجودة').strip() or 'مراقب الجودة'
        now_str = str(data.get('created_at') or timezone.now().strftime('%Y-%m-%d %H:%M')).strip()

        try:
            routing_piece, routing_step_index, cycle_number, routing_group = self._resolve_routing_qc_target(model, data, stage)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if stage == 'after_sewing' and routing_group is not None:
            pieces_cut_ref = get_routing_group_expected_quantity(routing_group, 'qc_after_sewing')
            default_part_type = _part_type_for_routing_piece(routing_piece)
        elif routing_piece is not None:
            pieces_cut_ref = get_routing_piece_expected_quantity(routing_piece, routing_step_index)
            default_part_type = _part_type_for_routing_piece(routing_piece)
        else:
            pieces_cut_ref = int(model.total_cut_pieces or model.target_cut_quantity or 0)
            model_default_part = (get_model_parts(model) or ['shirt'])[0]
            default_part_type = normalize_part_key(data.get('part_type') or data.get('partType') or model_default_part)

        advance_flag = parse_bool_flag(
            data.get('advance_stage') if 'advance_stage' in data else (
                data.get('advanceStage') if 'advanceStage' in data else data.get('approve')
            ),
            default=False,
        )

        parsed_entries = []
        try:
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                c_name = str(entry.get('color_name') or entry.get('colorName') or '').strip()
                sz = str(entry.get('size') or '').strip()
                if not c_name and not sz:
                    continue
                entry_part = (
                    default_part_type
                    if routing_piece is not None
                    else normalize_part_key(entry.get('part_type') or entry.get('partType') or default_part_type)
                )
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
                    str(entry.get('notes') or entry.get('defect_notes') or raw_notes or '').strip()
                    if can_write_notes else ''
                )
                parsed_entries.append({
                    'part_type': entry_part,
                    'color_name': c_name,
                    'size': sz,
                    'good_qty': g_qty,
                    'defect_qty': d_qty,
                    'notes': cell_notes,
                    'client_id': entry.get('id') or entry.get('client_id'),
                })
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        touched_parts = sorted({item['part_type'] for item in parsed_entries}) or [default_part_type]

        saved_by_id = {}
        try:
            with transaction.atomic():
                model = ModelItem.objects.select_for_update().get(pk=model.pk)
                qc_gate_stage = QC_STAGE_TO_ROUTING_KEY.get(stage, stage)
                qc_gate_step_id = None
                if routing_piece is not None:
                    matched_qc_step = ModelRoutingStep.objects.filter(
                        piece_id=routing_piece.pk,
                        step_index=routing_step_index,
                    ).only('id').first()
                    qc_gate_step_id = matched_qc_step.pk if matched_qc_step else None
                assert_model_not_blocked_for_stage(
                    model,
                    qc_gate_stage,
                    routing_step_id=qc_gate_step_id,
                    routing_piece_id=routing_piece.pk if routing_piece is not None else None,
                    routing_group_id=routing_group.pk if routing_group is not None else None,
                )
                prev_stages = dict(model.part_stages) if isinstance(model.part_stages, dict) else {}
                validate_qc_stage_progression(
                    model,
                    stage,
                    touched_parts,
                    routing_piece=routing_piece,
                    routing_step_index=routing_step_index,
                )

                for item in parsed_entries:
                    rec = upsert_qc_record(
                        model,
                        stage=stage,
                        part_type=item['part_type'],
                        color_name=item['color_name'],
                        size=item['size'],
                        pieces_cut=pieces_cut_ref,
                        good_qty=item['good_qty'],
                        defect_qty=item['defect_qty'],
                        notes=item['notes'],
                        can_write_notes=can_write_notes,
                        checked_by=inspector,
                        created_at_str=now_str,
                        client_id=item['client_id'],
                        routing_piece=routing_piece,
                        routing_step_index=routing_step_index,
                        cycle_number=cycle_number,
                    )
                    saved_by_id[rec.pk] = rec

                if advance_flag and routing_piece is not None and (model.routing_mode or 'legacy') == 'custom':
                    if stage == 'after_sewing' and routing_group is not None:
                        advance_routing_group_stage(model, routing_group.pk, 'qc_after_sewing')
                    else:
                        advance_routing_piece(
                            routing_piece,
                            QC_STAGE_TO_ROUTING_KEY.get(stage, stage),
                            completed_step_index=routing_step_index,
                        )
                    sync_custom_model_status(model, save=True)

                # Recompute per-part + aggregate stage counts from the records
                model._skip_timeline_signal = True
                if (model.part_stages or {}) != prev_stages:
                    model.save(update_fields=['part_stages', 'updated_at'])
                recompute_model_part_totals(model)
        except ModelStageBlockedError as exc:
            return stage_blocked_response(exc)
        except (ValueError, ValidationError, IntegrityError) as exc:
            return Response(
                {'detail': format_validation_error(exc, 'تعذر حفظ مصفوفة الجودة')},
                status=status.HTTP_400_BAD_REQUEST,
            )

        saved_ids = list(saved_by_id.keys())
        saved_list = list(
            QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group')
            .filter(pk__in=saved_ids)
        )
        stage_label = {
            'before_print': 'قبل الطباعة',
            'after_print': 'بعد الطباعة',
            'after_sewing': 'بعد المكن',
        }.get(stage, stage)
        total_good = sum(int(r.counted_pieces or 0) for r in saved_list)
        total_def = sum(int(r.defect_pieces or 0) for r in saved_list)
        piece_note = f" [{routing_piece.name} - دورة {cycle_number}]" if routing_piece is not None else ''
        set_audit_meta(
            request,
            action_type='update',
            target_name=model.model_code,
            details=f"حفظ مصفوفة الجودة ({stage_label}){piece_note} للموديل {model.model_code}: {len(saved_list)} خلية (سليم: {total_good}، تالف: {total_def})",
            changes=[
                {'field': 'stage', 'label': 'المرحلة', 'old': '—', 'new': stage_label},
                {'field': 'counted_pieces', 'label': 'إجمالي السليم', 'old': '—', 'new': str(total_good)},
                {'field': 'defect_pieces', 'label': 'إجمالي التالف', 'old': '—', 'new': str(total_def)},
            ],
        )

        refreshed_model = _refetch_model_for_serializer(model.pk)
        return Response({
            'model': ModelItemSerializer(refreshed_model, context={'request': request}).data,
            'qcRecords': QCRecordSerializer(saved_list, many=True).data,
        })


class PrintDispatchViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'printing'
    queryset = PrintDispatch.objects.select_related('model', 'routing_piece', 'routing_piece__group').all()
    serializer_class = PrintDispatchSerializer
    # التعديل يتم فقط عبر الإجراءات المخصصة (update_status/receive/skip_print).
    http_method_names = ['get', 'post', 'head', 'options']

    def create(self, request, *args, **kwargs):
        data = request.data
        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        profile = getattr(request, 'user_profile', None)
        can_printing_notes = True if not profile else (profile.has_perm('can_add_printing_notes') or profile.has_perm('can_add_qc_before_print_notes'))
        can_edit_cost = can_edit_department_prices(profile, 'edit_printing_prices')
        if (
            any(key in data for key in ('cost_per_piece', 'costPerPiece', 'total_cost', 'totalCost'))
            and not can_edit_cost
        ):
            raise PermissionDenied('ليس لديك صلاحية تعديل أسعار المطابع')

        shop_name = (data.get('shop_name') or data.get('shopName') or data.get('print_house') or '').strip()
        try:
            pieces = int(parse_finite_float(
                data.get('pieces_count') if 'pieces_count' in data else data.get('piecesCount'),
                'عدد القطع المرسلة',
                default=0,
                minimum=1,
            ))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        raw_rp_id = data.get('routing_piece_id') if 'routing_piece_id' in data else data.get('routingPieceId')
        raw_step_idx = data.get('routing_step_index') if 'routing_step_index' in data else data.get('routingStepIndex')
        raw_cycle = data.get('cycle_number') if 'cycle_number' in data else data.get('cycleNumber')
        try:
            rp_id = _parse_optional_pos_int(raw_rp_id)
            req_step_idx = _parse_optional_pos_int(raw_step_idx)
            req_cycle = _parse_optional_pos_int(raw_cycle)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        routing_piece = None
        routing_step_index = None
        cycle_number = 1
        if rp_id is not None:
            routing_piece = ModelRoutingPiece.objects.filter(pk=rp_id, model_item=model).first()
            if not routing_piece:
                return Response({'detail': 'قطعة خط السير المحددة غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)

        print_type = (data.get('print_type') or data.get('printType') or 'سلك سكرين مائي').strip()
        if routing_piece is not None:
            piece_type = _part_type_for_routing_piece(routing_piece)
            piece_label = (data.get('piece_label') or data.get('pieceLabel') or '').strip() or routing_piece.name[:100]
        else:
            piece_type = (data.get('piece_type') or data.get('pieceType') or 'shirt').strip() or 'shirt'
            if piece_type not in PART_TYPE_KEYS:
                piece_type = 'shirt'
            piece_label = (data.get('piece_label') or data.get('pieceLabel') or '').strip() or dict(PART_TYPE_CHOICES).get(piece_type, '')
        print_location = (data.get('print_location') or data.get('printLocation') or '').strip()
        print_details = (data.get('print_details') or data.get('printDetails') or '').strip()
        cost = 0.0
        if can_edit_cost:
            try:
                raw_cost = data.get('cost_per_piece') if 'cost_per_piece' in data else data.get('costPerPiece')
                cost = parse_finite_float(raw_cost, 'سعر الطباعة للقطعة', default=0.0, minimum=0.0)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        exp_date = data.get('expected_delivery_date') or data.get('expectedDeliveryDate') or None
        if exp_date and not isinstance(exp_date, date):
            exp_date = parse_date(str(exp_date)[:10])
        notes = (data.get('notes') or '').strip() if can_printing_notes else ''
        now_str = data.get('dispatched_at') or timezone.now().strftime('%Y-%m-%d %H:%M')
        user_name = data.get('user_name') or 'مسؤول المطابع'
        allow_over_limit = parse_bool_flag(
            data.get('allow_over_limit') if 'allow_over_limit' in data else data.get('allowOverLimit'),
            default=False,
        )
        req_client_id = data.get('id') or data.get('client_id') or data.get('request_id')

        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=model.pk)
            if req_client_id:
                existing_disp = PrintDispatch.objects.select_related('model', 'routing_piece', 'routing_piece__group').filter(client_id=str(req_client_id)).first()
                if existing_disp:
                    return Response(
                        PrintDispatchSerializer(existing_disp, context={'request': request}).data,
                        status=status.HTTP_200_OK,
                    )

            if (model.routing_mode or 'legacy') == 'custom' and routing_piece is not None:
                locked_piece = ModelRoutingPiece.objects.select_for_update().get(pk=routing_piece.pk)
                steps = list(ModelRoutingStep.objects.filter(piece_id=locked_piece.pk).order_by('step_index'))
                cur_step = get_piece_current_step(locked_piece, steps=steps)
                if cur_step is None or cur_step.stage_key != 'printing':
                    cur_label = cur_step.label if cur_step else 'مكتمل'
                    return Response(
                        {'detail': f'القطعة «{locked_piece.name}» لا تقف حالياً على مرحلة المطابع والتطريز (الخطوة الحالية: {cur_label}).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if req_step_idx is not None and int(req_step_idx) != int(cur_step.step_index):
                    return Response(
                        {'detail': f'رقم الخطوة المرسل (#{req_step_idx}) لا يطابق الخطوة الحالية للقطعة «{locked_piece.name}» (#{cur_step.step_index}).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                routing_step_index = int(cur_step.step_index)
                try:
                    assert_model_not_blocked_for_stage(
                        model,
                        'printing',
                        routing_step_id=cur_step.pk,
                    )
                except ModelStageBlockedError as exc:
                    return stage_blocked_response(exc)
                cycle_number = max(1, int(req_cycle if req_cycle is not None else (cur_step.cycle_number or 1)))
                expected_qty = get_routing_piece_expected_quantity(locked_piece, routing_step_index)
                if expected_qty <= 0:
                    return Response(
                        {'detail': 'لا يمكن إرسال القطعة للمطبعة قبل تسجيل كميات القص أو المرحلة السابقة.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if pieces > expected_qty and not allow_over_limit:
                    return Response(
                        {'detail': f'عدد القطع المرسلة للمطبعة ({pieces}) يتجاوز الكمية المتاحة للقطعة ({expected_qty}).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                disp = PrintDispatch.objects.create(
                    client_id=req_client_id,
                    model=model,
                    print_house=shop_name,
                    workshop=resolve_workshop_link(data, shop_name),
                    piece_type=piece_type,
                    piece_label=piece_label[:100],
                    routing_piece=locked_piece,
                    routing_step_index=routing_step_index,
                    cycle_number=cycle_number,
                    pieces_count=pieces,
                    print_type=print_type,
                    print_location=print_location,
                    print_details=print_details or None,
                    cost_per_piece=cost,
                    expected_delivery_date=exp_date if exp_date else None,
                    dispatched_at_str=now_str,
                    status='مرسل للمطبعة',
                    notes=notes,
                )
                sync_custom_model_status(model, save=False)
                model.print_house = shop_name
                if can_edit_cost:
                    model.print_cost_per_piece = cost
                if exp_date:
                    model.print_expected_date = exp_date
                model._skip_timeline_signal = True
                model.save()
            else:
                try:
                    assert_model_not_blocked_for_stage(model, 'printing')
                except ModelStageBlockedError as exc:
                    return stage_blocked_response(exc)
                if (model.status or '').strip() in ('مرحلة التصميم', 'تصميم'):
                    return Response(
                        {'detail': 'لا يمكن إرسال الموديل للمطبعة وهو لا يزال في مرحلة التصميم؛ يجب صرف القماش والقص أولاً.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                part_cut = 0
                if piece_type in ('shirt', 'pants', 'jacket'):
                    part_cut = int(getattr(model, f'cut_{piece_type}_pieces', 0) or 0)
                if part_cut <= 0:
                    part_cut = int(model.total_cut_pieces or 0)
                if part_cut <= 0:
                    return Response(
                        {'detail': 'لا يمكن إرسال الموديل للمطبعة قبل تسجيل كميات القص الفعلية.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if pieces > part_cut and not allow_over_limit:
                    return Response(
                        {'detail': f'عدد القطع المرسلة للمطبعة ({pieces}) يتجاوز الكمية المقصوصة ({part_cut}).'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                disp = PrintDispatch.objects.create(
                    client_id=req_client_id,
                    model=model,
                    print_house=shop_name,
                    workshop=resolve_workshop_link(data, shop_name),
                    piece_type=piece_type,
                    piece_label=piece_label[:100],
                    pieces_count=pieces,
                    print_type=print_type,
                    print_location=print_location,
                    print_details=print_details or None,
                    cost_per_piece=cost,
                    expected_delivery_date=exp_date if exp_date else None,
                    dispatched_at_str=now_str,
                    status='مرسل للمطبعة',
                    notes=notes,
                )

                # Only this part is at the printing stage; the coarse status follows it.
                advance_parts_to_stage(model, 'printing', [piece_type])
                derive_pipeline_status(model)
                model.print_house = shop_name
                if can_edit_cost:
                    model.print_cost_per_piece = cost
                if exp_date:
                    model.print_expected_date = exp_date
                model._skip_timeline_signal = True
                model.save()

            cycle_suffix = f" (دورة {cycle_number})" if routing_piece is not None and cycle_number > 1 else ''
            tl_notes = f"تم إرسال {pieces} قطعة ({piece_label}{cycle_suffix}) للتشغيل ({print_type}){f' - موعد الاستلام المتوقع: {exp_date}' if exp_date else ''}"
            if print_location:
                tl_notes += f" | مكان الطباعة: {print_location}"
            if notes:
                tl_notes += f" | ملاحظات: {notes}"

            ModelTimeline.objects.create(
                model=model,
                stage='المطابع والتطريز',
                title=f"إرسال للمطبعة: {shop_name}{cycle_suffix}",
                notes=tl_notes,
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'printing_dispatch',
                    'record_id': get_ext_id(disp),
                    'shop_name': shop_name,
                    'piece_type': piece_type,
                    'piece_label': piece_label,
                    'routing_piece_id': disp.routing_piece_id,
                    'routing_step_index': disp.routing_step_index,
                    'cycle_number': int(disp.cycle_number or 1),
                    'print_type': print_type,
                    'print_location': print_location,
                    'print_details': print_details,
                    'pieces_count': pieces,
                    'cost_per_piece': cost,
                    'expected_delivery_date': str(exp_date or ''),
                    'dispatched_at': now_str,
                    'status': 'مرسل للمطبعة',
                    'worker_notes': notes,
                    'operator_name': user_name,
                }
            )
        set_audit_meta(
            request,
            section='المطابع والتطريز',
            action_type='create',
            target_name=f"{model.model_code} - {shop_name}",
            details=f"إرسال {pieces} قطعة ({piece_label}{cycle_suffix}) للموديل {model.model_code} إلى مطبعة {shop_name}",
        )
        try:
            from .views_chat import emit_chat_bot_alert
            emit_chat_bot_alert(
                'stage_ready',
                f"🖨️ انتقال لمرحلة الطباعة: تم إرسال {pieces} قطعة ({piece_label}{cycle_suffix}) من الموديل {model.model_code} إلى مطبعة ({shop_name}).",
                model_item=model,
            )
        except Exception:
            pass
        disp = PrintDispatch.objects.select_related('model', 'routing_piece', 'routing_piece__group').get(pk=disp.pk)
        return Response(PrintDispatchSerializer(disp, context={'request': request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def update_status(self, request, pk=None):
        disp_obj = self.get_object()
        data = request.data
        new_status = data.get('status') or 'تم الاستلام بالمصنع'
        user_name = data.get('user_name') or 'مسؤول المطابع'
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        clean_notes = (data.get('notes') or '').strip()

        received_qty_raw = data.get('received_qty')
        if received_qty_raw is None:
            received_qty_raw = data.get('receivedQty')
        quick_receive = parse_bool_flag(
            data.get('quick_receive') if 'quick_receive' in data else data.get('quickReceive'),
            default=False,
        )
        has_qty_input = received_qty_raw not in (None, '')
        is_receiving = (
            quick_receive
            or new_status in ('تم الاستلام', 'تم الاستلام بالمصنع')
            or has_qty_input
        )

        with transaction.atomic():
            disp = PrintDispatch.objects.select_for_update(of=('self',)).select_related('model').get(pk=disp_obj.pk)
            m = ModelItem.objects.select_for_update(of=('self',)).get(pk=disp.model_id)

            total_pieces = int(disp.pieces_count or 0)
            already_received = int(disp.received_pieces or 0)
            remaining_before = max(0, total_pieces - already_received)

            if is_receiving:
                if quick_receive:
                    if disp.status in ('تم الاستلام', 'تم الاستلام بالمصنع') and remaining_before <= 0:
                        return Response(
                            {'detail': 'تم استلام هذه التشغيلة مسبقاً'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    batch_qty = remaining_before
                else:
                    if remaining_before <= 0:
                        return Response(
                            {'detail': 'تم استلام كامل كمية هذه التشغيلة مسبقاً'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if not has_qty_input:
                        return Response(
                            {'detail': 'يجب تحديد عدد القطع المستلمة صراحةً (أكبر من صفر)'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    try:
                        requested_qty = int(received_qty_raw)
                    except (TypeError, ValueError):
                        return Response(
                            {'detail': 'عدد القطع المستلمة يجب أن يكون رقماً صحيحاً موجباً'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if requested_qty <= 0:
                        return Response(
                            {'detail': 'عدد القطع المستلمة يجب أن يكون أكبر من صفر'},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if requested_qty > remaining_before:
                        return Response(
                            {
                                'detail': f'لا يمكن استلام ({requested_qty}) قطعة — المتبقي عند المطبعة ({remaining_before}) قطعة فقط'
                            },
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    batch_qty = requested_qty

                disp.received_pieces = already_received + batch_qty
                history = list(disp.receive_history) if isinstance(disp.receive_history, list) else []
                history_entry = {
                    'date': now_str,
                    'qty': batch_qty,
                    'total_received': disp.received_pieces,
                    'user': user_name,
                    'notes': clean_notes,
                }
                if quick_receive:
                    history_entry['quick_receive'] = True
                history.append(history_entry)
                disp.receive_history = history
                disp.received_date = date.today()
                disp.received_at_str = now_str
                if clean_notes:
                    from .services_stages import _append_receive_note
                    disp.notes = _append_receive_note(disp.notes, clean_notes)
                is_complete = quick_receive or (disp.received_pieces >= total_pieces)
                disp.status = 'تم الاستلام بالمصنع' if is_complete else 'استلام جزئي'
            else:
                batch_qty = 0
                is_complete = False
                disp.status = new_status
            disp.save()

            if is_receiving:
                if (m.routing_mode or 'legacy') == 'custom' and disp.routing_piece_id:
                    other_pending_same_step = PrintDispatch.objects.filter(
                        model=m,
                        routing_piece_id=disp.routing_piece_id,
                        routing_step_index=disp.routing_step_index,
                        cycle_number=disp.cycle_number,
                    ).exclude(pk=disp.pk).exclude(
                        status__in=('تم الاستلام', 'تم الاستلام بالمصنع')
                    ).exists()
                    if is_complete and not other_pending_same_step:
                        advance_routing_piece(
                            disp.routing_piece_id,
                            'printing',
                            completed_step_index=disp.routing_step_index,
                        )
                        sync_custom_model_status(m, save=True)
                else:
                    # لا نُرقّي القطعة إلى «العد بعد الطباعة» إلا عند اكتمال استلام كامل الكمية
                    # وعدم وجود إرساليات مطابع أخرى معلقة لنفس القطعة.
                    other_pending_same_part = PrintDispatch.objects.filter(
                        model=m,
                        piece_type=disp.piece_type or 'shirt',
                    ).exclude(pk=disp.pk).exclude(
                        status__in=('تم الاستلام', 'تم الاستلام بالمصنع')
                    ).exists()
                    if is_complete and not other_pending_same_part:
                        advance_parts_to_stage(m, 'qc_after_print', [disp.piece_type or 'shirt'])
                        derive_pipeline_status(m)
                        m._skip_timeline_signal = True
                        m.save()
                label = disp.piece_label or dict(PART_TYPE_CHOICES).get(disp.piece_type or 'shirt', disp.piece_type or '')
                tl_notes = (
                    (
                        f"تم تسجيل استلام [{label}] من مطبعة {disp.print_house} بتاريخ {now_str} "
                        f"(بانتظار العد الفعلي وتقييم المطبعة في الفرز بعد الطباعة)"
                        + (f" | ملاحظات: {clean_notes}" if clean_notes else '')
                    )
                    if quick_receive
                    else (
                        f"استلام دفعة ({batch_qty} قطعة) [{label}] — إجمالي المستلم {disp.received_pieces} من {total_pieces} "
                        f"من {disp.print_house}"
                        + (" وتوجيه الموديل تلقائياً للعد بعد الطباعة" if is_complete else "")
                        + (f" | ملاحظات: {clean_notes}" if clean_notes else '')
                    )
                )
                ModelTimeline.objects.create(
                    model=m,
                    stage='العد بعد الطباعة' if is_complete else 'المطابع والتطريز',
                    title='استلام الموديل من المطبعة' if is_complete else 'استلام جزئي من المطبعة',
                    notes=tl_notes,
                    user=user_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'printing_received',
                        'record_id': get_ext_id(disp),
                        'shop_name': disp.print_house,
                        'piece_type': disp.piece_type or 'shirt',
                        'piece_label': label,
                        'print_type': disp.print_type,
                        'print_location': disp.print_location or '',
                        'pieces_count': disp.pieces_count,
                        'batch_qty': batch_qty,
                        'received_pieces': disp.received_pieces,
                        'remaining_pieces': max(0, total_pieces - disp.received_pieces),
                        'received_at': now_str,
                        'quick_receive': quick_receive,
                        'status': disp.status,
                        'worker_notes': clean_notes,
                        'operator_name': user_name,
                    }
                )
        set_audit_meta(
            request,
            section='المطابع والتطريز',
            action_type='status_change',
            target_name=f"{m.model_code} - {disp.print_house}",
            details=(
                f"تسجيل استلام [{disp.piece_label or disp.piece_type}] لموديل {m.model_code} "
                f"من {disp.print_house} بتاريخ {now_str}"
                if quick_receive
                else f"تحديث حالة إرسالية المطبعة ({disp.print_house}) لموديل {m.model_code} إلى {disp.status}"
            ),
        )
        disp = PrintDispatch.objects.select_related('model', 'routing_piece', 'routing_piece__group').get(pk=disp.pk)
        return Response(PrintDispatchSerializer(disp, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def receive(self, request, pk=None):
        if hasattr(request.data, '_mutable'):
            request.data._mutable = True
        if isinstance(request.data, dict):
            request.data['status'] = 'تم الاستلام بالمصنع'
        return self.update_status(request, pk=pk)

    @action(detail=False, methods=['post'], url_path='skip_print')
    def skip_print(self, request):
        """Skips the printing stage for a single part (or routing piece) and sends it to the next stage."""
        model = resolve_by_id(ModelItem, request.data.get('model_id') or request.data.get('modelId'))
        if not model:
            return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        raw_rp_id = (
            request.data.get('routing_piece_id')
            if 'routing_piece_id' in request.data
            else request.data.get('routingPieceId')
        )
        try:
            rp_id = _parse_optional_pos_int(raw_rp_id)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        piece_type = normalize_part_key(
            request.data.get('piece_type') or request.data.get('pieceType') or 'shirt'
        )
        user_name = request.data.get('user_name') or 'مسؤول المطابع'
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        label = dict(PART_TYPE_CHOICES).get(piece_type, piece_type)

        with transaction.atomic():
            model = ModelItem.objects.select_for_update().get(pk=model.pk)
            if (model.routing_mode or 'legacy') == 'custom' and rp_id is not None:
                locked_piece = ModelRoutingPiece.objects.select_for_update().filter(
                    pk=rp_id, model_item=model
                ).first()
                if not locked_piece:
                    return Response({'detail': 'قطعة خط السير غير موجودة لهذا الموديل.'}, status=status.HTTP_400_BAD_REQUEST)
                cur_step_for_gate = get_piece_current_step(locked_piece)
                try:
                    assert_model_not_blocked_for_stage(
                        model,
                        'printing',
                        routing_step_id=cur_step_for_gate.pk if cur_step_for_gate else None,
                    )
                except ModelStageBlockedError as exc:
                    return stage_blocked_response(exc)
                label = locked_piece.name
                piece_type = _part_type_for_routing_piece(locked_piece)
                res = advance_routing_piece(locked_piece, 'printing')
                if not res.get('advanced'):
                    return Response(
                        {'detail': f'القطعة «{locked_piece.name}» لا تقف حالياً على مرحلة المطابع والتطريز.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                # إذا كانت الخطوة التالية مباشرةً هي "عد بعد الطباعة" لنفس الدورة، نتخطاها أيضاً
                if res.get('next_stage_key') == 'qc_after_print':
                    advance_routing_piece(locked_piece, 'qc_after_print', completed_step_index=res.get('new_step_index'))
                sync_custom_model_status(model, save=True)
            else:
                try:
                    assert_model_not_blocked_for_stage(model, 'printing')
                except ModelStageBlockedError as exc:
                    return stage_blocked_response(exc)
                if model.status in ('مرحلة التصميم', 'تصميم'):
                    return Response(
                        {'detail': 'لا يمكن تخطي المطابع لموديل لا يزال في مرحلة التصميم'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                advance_parts_to_stage(model, 'sewing', [piece_type])
                derive_pipeline_status(model)
                model._skip_timeline_signal = True
                model.save()

            ModelTimeline.objects.create(
                model=model,
                stage='المطابع والتطريز',
                title=f'تخطي المطابع للقطعة [{label}]',
                notes=f'تم تخطي مرحلة المطابع والتطريز للقطعة [{label}] وتحويلها للمرحلة التالية',
                user=user_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'printing_skipped',
                    'piece_type': piece_type,
                    'piece_label': label,
                    'routing_piece_id': rp_id,
                    'operator_name': user_name,
                }
            )
        set_audit_meta(
            request,
            action_type='status_change',
            target_name=f'{model.model_code} - {label}',
            details=f"تخطى مرحلة المطابع للقطعة [{label}] بالموديل {model.model_code}",
            changes=[
                {'field': 'stage', 'label': f'مرحلة القطعة ({label})', 'old': 'المطابع', 'new': 'المرحلة التالية'},
            ],
        )
        refreshed_model = _refetch_model_for_serializer(model.pk)
        return Response(ModelItemSerializer(refreshed_model, context={'request': request}).data)


class SewingDispatchViewSet(BasePermViewSet):
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'sewing'
    queryset = SewingDispatch.objects.select_related('model', 'routing_group', 'routing_piece').all()
    serializer_class = SewingDispatchSerializer
    # الإنشاء يتم عبر إجراء الموديل dispatch_to_sewing، والتعديل عبر receive فقط.
    http_method_names = ['get', 'post', 'head', 'options']

    def create(self, request, *args, **kwargs):
        """يمنع إنشاء إرسالية مكن مباشرة (تتجاوز حماية الأسعار) — استخدم إجراء الموديل."""
        return Response(
            {'detail': 'أنشئ إرسالية المكن من خلال الموديل (dispatch_to_sewing) لضمان حماية الأسعار.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def update(self, request, *args, **kwargs):
        return Response(
            {'detail': 'تعديل إرسالية المكن متاح عبر إجراءات الاستلام فقط.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @action(detail=True, methods=['post'])
    def receive(self, request, pk=None):
        disp_obj = self.get_object()
        user = request.data.get('user') or request.data.get('user_name') or 'مراقب الجودة'
        notes = request.data.get('notes') or ''
        received_qty = request.data.get('received_qty')
        if received_qty is None:
            received_qty = request.data.get('receivedQty')
        quick_receive = parse_bool_flag(
            request.data.get('quick_receive')
            if 'quick_receive' in request.data
            else request.data.get('quickReceive'),
            default=False,
        )
        try:
            disp = receive_model_from_sewing_service(
                get_ext_id(disp_obj),
                user,
                notes=notes,
                received_qty=received_qty,
                quick_receive=quick_receive,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        set_audit_meta(
            request,
            section='المكن',
            action_type='status_change',
            target_name=f"{disp.model.model_code} - {disp.workshop_name}",
            details=(
                f"تسجيل استلام [{disp.piece_label or disp.piece_type}] لموديل {disp.model.model_code} "
                f"من ورشة {disp.workshop_name} بتاريخ {disp.received_at_str or ''}"
                if quick_receive
                else f"استلام إرسالية مكن لموديل {disp.model.model_code} من ورشة {disp.workshop_name} ({disp.status})"
            ),
        )
        disp = SewingDispatch.objects.select_related('model', 'routing_group', 'routing_piece').get(pk=disp.pk)
        return Response(SewingDispatchSerializer(disp, context={'request': request}).data)


class PackagingMaterialRuleViewSet(BasePermViewSet):
    """
    قواعد خامات التشغيل والأمبالاج (فئات ديناميكية قابلة للإضافة والحذف).
    الحفظ يستقبل تفاصيل كل مقاس داخل نفس الطلب عبر الحقل size_rules.
    """
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'assembly_packaging'
    queryset = PackagingMaterialRule.objects.prefetch_related(
        'size_rules', 'size_rules__rule', 'size_rules__supplier',
        'size_rules__transactions'
    ).all()
    serializer_class = PackagingMaterialRuleSerializer

    def _as_float(self, value, default=0.0):
        try:
            num = float(value)
            if not math.isfinite(num):
                return default
            return max(0.0, num)
        except (TypeError, ValueError):
            return default

    def _apply_size_rows(self, rule, rows, can_edit_prices=False):
        """Upserts the size-level rows of a rule and drops the removed ones safely."""
        keep_ids = []
        now_str = timezone.now().strftime('%Y-%m-%d %H:%M')
        for row in rows:
            if not isinstance(row, dict):
                continue
            size_group_id = str(row.get('size_group_id') or '').strip()
            size_row = rule.size_rules.select_for_update().filter(size_group_id=size_group_id).first()
            is_new = size_row is None
            old_stock = round(float(size_row.current_stock or 0), 3) if size_row is not None else 0.0
            if size_row is None:
                size_row = PackagingMaterialSizeRule(rule=rule, size_group_id=size_group_id)
            size_row.size_group_name = row.get('size_group_name') or size_row.size_group_name or ''
            size_row.consumption_per_piece = self._as_float(row.get('consumption_per_piece'))
            size_row.dimensions_spec = row.get('dimensions_spec') or ''
            supplier_val = row.get('supplier_id') or row.get('supplier')
            size_row.supplier = resolve_by_id(Supplier, supplier_val) if supplier_val else None
            size_row.min_alert_threshold = self._as_float(row.get('min_alert_threshold'))
            # سعر الوحدة يُكتب فقط لمن يملك صلاحية تعديل أسعار الأسمبلي/الخامات.
            if can_edit_prices and row.get('price_per_unit') is not None:
                size_row.price_per_unit = self._as_float(row.get('price_per_unit'))
            stock_changed = False
            if row.get('current_stock') is not None:
                incoming_stock = round(self._as_float(row.get('current_stock')), 3)
                if is_new or abs(incoming_stock - old_stock) > 1e-6:
                    size_row.current_stock = incoming_stock
                    stock_changed = not is_new
            size_row.save()
            if stock_changed:
                PackagingMaterialTransaction.objects.create(
                    size_rule=size_row,
                    operation='adjust',
                    amount=float(size_row.current_stock or 0),
                    price_per_unit=float(size_row.price_per_unit or 0),
                    notes=f'تعديل رصيد مباشر من إعدادات القاعدة (من {old_stock:g} إلى {float(size_row.current_stock or 0):g})',
                    timestamp=now_str,
                )
            keep_ids.append(size_row.pk)
        # Never drop rows that still hold stock or a movement history; only prune empties.
        rule.size_rules.exclude(pk__in=keep_ids).filter(
            current_stock=0, transactions__isnull=True
        ).delete()


    def _save_rule(self, request, instance=None):
        data = request.data
        profile = getattr(request, 'user_profile', None)
        can_edit_prices = can_edit_department_prices(profile, 'edit_assembly_prices')
        rows = data.get('size_rules')
        if isinstance(rows, list):
            for row in rows:
                if isinstance(row, dict) and row.get('price_per_unit') not in (None, '') and not can_edit_prices:
                    raise PermissionDenied('ليس لديك صلاحية تعديل أسعار خامات التشغيل')
        size_rule_changes = []
        with transaction.atomic():
            if instance is not None:
                rule = PackagingMaterialRule.objects.select_for_update().get(pk=instance.pk)
            else:
                material_key = str(data.get('material_key') or '').strip()[:60]
                if not material_key:
                    # New category added from the UI without a key → generate a stable one.
                    material_key = f"custom-{secrets.token_hex(5)}"
                rule = PackagingMaterialRule.objects.select_for_update().filter(material_key=material_key).first()
                if rule is None:
                    rule = PackagingMaterialRule(material_key=material_key)
            before_size_map = {}
            if rule.pk:
                for sr in rule.size_rules.all():
                    before_size_map[sr.size_group_id] = {
                        'name': sr.size_group_name or sr.size_group_id,
                        'stock': round(float(sr.current_stock or 0), 3),
                        'consumption': round(float(sr.consumption_per_piece or 0), 3),
                        'price': round(float(sr.price_per_unit or 0), 2),
                    }
            rule.name = (
                str(data.get('name') or '').strip()
                or rule.name
                or PACKAGING_MATERIAL_LABELS.get(rule.material_key, rule.material_key)
            )
            icon = data.get('icon')
            if icon is not None:
                rule.icon = str(icon).strip()[:20]
            unit = data.get('unit')
            if unit in PACKAGING_MATERIAL_UNIT_KEYS:
                rule.unit = unit
            rule_mode = data.get('rule_mode')
            if rule_mode in PACKAGING_MATERIAL_RULE_MODE_KEYS:
                rule.rule_mode = rule_mode
            groups = data.get('applicable_size_groups')
            if isinstance(groups, list):
                rule.applicable_size_groups = [str(group) for group in groups]
            if 'is_active' in data:
                rule.is_active = bool(data.get('is_active'))
            rule.save()

            rows = data.get('size_rules')
            if isinstance(rows, list):
                self._apply_size_rows(rule, rows, can_edit_prices=can_edit_prices)
                after_size_map = {
                    sr.size_group_id: {
                        'name': sr.size_group_name or sr.size_group_id,
                        'stock': round(float(sr.current_stock or 0), 3),
                        'consumption': round(float(sr.consumption_per_piece or 0), 3),
                        'price': round(float(sr.price_per_unit or 0), 2),
                    }
                    for sr in rule.size_rules.all()
                }
                for sg_id in sorted(set(before_size_map.keys()) | set(after_size_map.keys())):
                    b = before_size_map.get(sg_id)
                    a = after_size_map.get(sg_id)
                    sg_label = (a or b or {}).get('name') or sg_id
                    if b is None and a is not None:
                        size_rule_changes.append({
                            'field': f'size_rule_{sg_id}',
                            'label': f'مقاس ({sg_label})',
                            'old': '—',
                            'new': f"رصيد: {a['stock']:g} | استهلاك: {a['consumption']:g}",
                        })
                    elif a is None and b is not None:
                        size_rule_changes.append({
                            'field': f'size_rule_{sg_id}',
                            'label': f'مقاس ({sg_label})',
                            'old': f"رصيد: {b['stock']:g} | استهلاك: {b['consumption']:g}",
                            'new': 'محذوف',
                        })
                    elif a is not None and b is not None:
                        if a['stock'] != b['stock']:
                            size_rule_changes.append({
                                'field': f'size_rule_stock_{sg_id}',
                                'label': f'رصيد ({sg_label})',
                                'old': f"{b['stock']:g}",
                                'new': f"{a['stock']:g}",
                            })
                        if a['consumption'] != b['consumption']:
                            size_rule_changes.append({
                                'field': f'size_rule_consumption_{sg_id}',
                                'label': f'استهلاك ({sg_label})',
                                'old': f"{b['consumption']:g}",
                                'new': f"{a['consumption']:g}",
                            })
                        if can_edit_prices and a['price'] != b['price']:
                            size_rule_changes.append({
                                'field': 'price_per_unit',
                                'label': f'سعر الوحدة ({sg_label})',
                                'old': f"{b['price']:g}",
                                'new': f"{a['price']:g}",
                            })
                if can_edit_prices:
                    prices = [
                        self._as_float(row.get('price_per_unit'))
                        for row in rows if isinstance(row, dict)
                    ]
                    if prices:
                        log_price_change(
                            request, 'خامات التشغيل', rule.label,
                            'سعر وحدة الخامة', max(prices),
                        )

        if size_rule_changes:
            set_audit_meta(
                request,
                section='خامات التشغيل',
                action_type='create' if instance is None else 'update',
                target_name=rule.label,
                details=f"حفظ قاعدة خامة التشغيل ({rule.label}) مع تحديث {len(size_rule_changes)} بند مقاس",
                changes=size_rule_changes,
            )

        return Response(
            PackagingMaterialRuleSerializer(rule, context={'request': request}).data,
            status=status.HTTP_200_OK
        )

    def create(self, request, *args, **kwargs):
        return self._save_rule(request)

    def update(self, request, *args, **kwargs):
        return self._save_rule(request, self.get_object())

    def destroy(self, request, *args, **kwargs):
        rule = self.get_object()
        label = rule.label
        if rule.size_rules.filter(current_stock__gt=0).exists():
            return Response(
                {'detail': f'لا يمكن حذف خامة التشغيل ({label}) لوجود رصيد فعلي بالمخزن. قم بتصفير الرصيد أولاً.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if PackagingMaterialTransaction.objects.filter(size_rule__rule=rule).exists():
            return Response(
                {'detail': f'لا يمكن حذف خامة التشغيل ({label}) لوجود سجل حركات تاريخية مرتبط بها حفاظاً على دقة التقارير.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if rule.size_rules.filter(consumption_per_piece__gt=0).exists():
            return Response(
                {'detail': f'لا يمكن حذف خامة التشغيل ({label}) لوجود قواعد استهلاك نشطة مرتبطة بها.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        rule.delete()
        return Response(
            {'detail': f'تم حذف خامة التشغيل ({label}) بنجاح'},
            status=status.HTTP_200_OK
        )

    @action(detail=True, methods=['post'])
    def record_transaction(self, request, pk=None):
        rule = self.get_object()
        data = request.data
        size_rule = resolve_by_id(
            PackagingMaterialSizeRule, data.get('size_rule_id') or data.get('size_rule')
        )
        if not size_rule or size_rule.rule_id != rule.pk:
            return Response({'detail': 'صف خامة التشغيل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        operation = data.get('operation') or 'add'
        if operation not in ('add', 'deduct', 'adjust'):
            return Response({'detail': 'نوع الحركة غير صحيح'}, status=status.HTTP_400_BAD_REQUEST)
        price_per_unit, _total = read_department_cost_payload(
            request, getattr(request, 'user_profile', None),
            'edit_assembly_prices', 'أسعار خامات التشغيل',
        )
        req_client_id = data.get('id') or data.get('client_id') or data.get('request_id')
        model_code_ref = str(data.get('modelCodeRef') or data.get('model_code_ref') or '').strip()
        linked_model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if linked_model is None and model_code_ref:
            linked_model = ModelItem.objects.filter(model_code__iexact=model_code_ref, is_deleted=False).first()
        old_stock = float(size_rule.current_stock or 0)
        try:
            txn = apply_packaging_material_transaction(
                size_rule, operation, data.get('amount'), data.get('notes') or '',
                data.get('timestamp') or '', price_per_unit=price_per_unit,
                client_id=req_client_id, model=linked_model, model_code_ref=model_code_ref,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if getattr(txn, '_idempotent_hit', False):
            return Response({
                'sizeRule': PackagingMaterialSizeRuleSerializer(
                    size_rule, context={'request': request}
                ).data,
                'transaction': PackagingMaterialTransactionSerializer(
                    txn, context={'request': request}
                ).data,
            }, status=status.HTTP_200_OK)
        new_stock = float(size_rule.current_stock or 0)
        op_label = {'add': 'وارد (إضافة)', 'deduct': 'منصرف (خصم)', 'adjust': 'تعديل رصيد'}.get(operation, operation)
        set_audit_meta(
            request,
            action_type='transaction',
            target_name=str(size_rule),
            details=f"سجّل حركة خامات تشغيل ({op_label}) بكمية {data.get('amount')} على {size_rule}",
            changes=[
                {'field': 'operation', 'label': 'نوع الحركة', 'old': '—', 'new': op_label},
                {'field': 'current_stock', 'label': 'الرصيد', 'old': f'{old_stock:g}', 'new': f'{new_stock:g}'},
            ],
        )
        log_price_change(
            request, 'خامات التشغيل', str(size_rule),
            'سعر وحدة الخامة', price_per_unit,
        )
        return Response({
            'sizeRule': PackagingMaterialSizeRuleSerializer(
                size_rule, context={'request': request}
            ).data,
            'transaction': PackagingMaterialTransactionSerializer(
                txn, context={'request': request}
            ).data,
        }, status=status.HTTP_201_CREATED)


class PackagingMaterialTransactionViewSet(BasePermViewSet):
    """سجل حركات مخزون خامات التشغيل (وارد / منصرف / تعديل رصيد)."""
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'assembly_packaging'
    queryset = PackagingMaterialTransaction.objects.select_related('size_rule', 'model').all()
    serializer_class = PackagingMaterialTransactionSerializer
    # الحركات تُسجَّل فقط؛ لا تعديل/حذف لسجلات المخزون التاريخية.
    http_method_names = ['get', 'post', 'head', 'options']

    def create(self, request, *args, **kwargs):
        data = request.data
        size_rule = resolve_by_id(
            PackagingMaterialSizeRule, data.get('size_rule_id') or data.get('size_rule')
        )
        if not size_rule:
            return Response({'detail': 'صف خامة التشغيل غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        operation = data.get('operation') or 'add'
        if operation not in ('add', 'deduct', 'adjust'):
            return Response({'detail': 'نوع الحركة غير صحيح'}, status=status.HTTP_400_BAD_REQUEST)
        price_per_unit, _total = read_department_cost_payload(
            request, getattr(request, 'user_profile', None),
            'edit_assembly_prices', 'أسعار خامات التشغيل',
        )
        req_client_id = data.get('id') or data.get('client_id') or data.get('request_id')
        model_code_ref = str(data.get('modelCodeRef') or data.get('model_code_ref') or '').strip()
        linked_model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if linked_model is None and model_code_ref:
            linked_model = ModelItem.objects.filter(model_code__iexact=model_code_ref, is_deleted=False).first()
        old_stock = float(size_rule.current_stock or 0)
        try:
            txn = apply_packaging_material_transaction(
                size_rule, operation, data.get('amount'), data.get('notes') or '',
                data.get('timestamp') or '', price_per_unit=price_per_unit,
                client_id=req_client_id, model=linked_model, model_code_ref=model_code_ref,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if getattr(txn, '_idempotent_hit', False):
            return Response({
                'sizeRule': PackagingMaterialSizeRuleSerializer(
                    size_rule, context={'request': request}
                ).data,
                'transaction': PackagingMaterialTransactionSerializer(
                    txn, context={'request': request}
                ).data,
            }, status=status.HTTP_200_OK)
        new_stock = float(size_rule.current_stock or 0)
        op_label = {'add': 'وارد (إضافة)', 'deduct': 'منصرف (خصم)', 'adjust': 'تعديل رصيد'}.get(operation, operation)
        set_audit_meta(
            request,
            action_type='transaction',
            target_name=str(size_rule),
            details=f"سجّل حركة خامات تشغيل ({op_label}) بكمية {data.get('amount')} على {size_rule}",
            changes=[
                {'field': 'operation', 'label': 'نوع الحركة', 'old': '—', 'new': op_label},
                {'field': 'current_stock', 'label': 'الرصيد', 'old': f'{old_stock:g}', 'new': f'{new_stock:g}'},
            ],
        )
        log_price_change(
            request, 'خامات التشغيل', str(size_rule),
            'سعر وحدة الخامة', price_per_unit,
        )
        return Response({
            'sizeRule': PackagingMaterialSizeRuleSerializer(
                size_rule, context={'request': request}
            ).data,
            'transaction': PackagingMaterialTransactionSerializer(
                txn, context={'request': request}
            ).data,
        }, status=status.HTTP_201_CREATED)


class WorkshopEvaluationViewSet(BasePermViewSet):
    """
    إدارة تقييمات الورش والمطابع (1–5 نجوم: ميعاد التسليم، جودة الشغل، جودة التشطيب).
    يدعم التقييم عند استلام إرسالية المطبعة أو المكن أو التشطيب أو من زر التقييم المباشر،
    ويحدث التقييم تلقائياً إن كان مسجلاً لنفس الإرسالية.
    """
    queryset = WorkshopEvaluation.objects.select_related(
        'workshop', 'model', 'print_dispatch', 'sewing_dispatch',
        'finishing_record', 'assembly_stage_record'
    ).filter(model__is_deleted=False)
    serializer_class = WorkshopEvaluationSerializer

    READ_PERMS = (
        'qc_view', 'qc_edit',
        'printing_view', 'printing_edit',
        'sewing_view', 'sewing_edit',
        'assembly_packaging_view', 'assembly_packaging_edit',
        'reports_view', 'reports_edit', 'can_reports',
        'models_tracking_view', 'models_tracking_edit',
    )
    WRITE_PERMS = (
        'qc_edit', 'printing_edit', 'sewing_edit', 'assembly_packaging_edit',
        'reports_edit', 'manage_permissions',
    )

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        profile = getattr(request, 'user_profile', None)
        if is_sudo_account(profile):
            return
        if profile is None:
            raise PermissionDenied('مطلوب تسجيل الدخول')
        if request.method in permissions.SAFE_METHODS:
            if not any(profile.has_perm(p) for p in self.READ_PERMS):
                raise PermissionDenied('ليس لديك صلاحية عرض تقييمات الورش')
        else:
            if not any(profile.has_perm(p) for p in self.WRITE_PERMS):
                raise PermissionDenied('ليس لديك صلاحية تسجيل أو تعديل تقييمات الورش')

    def _parse_rating(self, data, *keys, default=5):
        raw = None
        for k in keys:
            if k in data and data.get(k) not in (None, ''):
                raw = data.get(k)
                break
        if raw is None:
            return default
        try:
            val = int(round(float(raw)))
        except (TypeError, ValueError):
            raise ValueError('التقييم يجب أن يكون رقماً صحيحاً بين 1 و 5')
        if val < 1 or val > 5:
            raise ValueError('التقييم يجب أن يكون بين 1 و 5 نجوم')
        return val

    def _extract_criteria_scores(self, data, stage: str, delivery_timeliness: int, work_quality: int, finishing_quality: int, existing_scores=None):
        """
        يستخرج درجات المعايير المخصصة حسب نوع الجهة (printing / sewing / finishing)
        مع مزامنة الحقول التاريخية (delivery_timeliness / work_quality / finishing_quality)
        وضمان عدم ظهور «جودة التشطيب» أبداً في معايير المطابع.
        """
        raw_map = data.get('criteria_scores') or data.get('criteriaScores')
        if not isinstance(raw_map, dict):
            raw_map = {}
        base_existing = existing_scores if isinstance(existing_scores, dict) else {}

        defs = get_workshop_criteria_defs(stage)
        scores = {}
        explicit_any = bool(raw_map)

        camel_aliases = {
            'print_quality': ('print_quality', 'printQuality', 'work_quality', 'workQuality'),
            'color_accuracy': ('color_accuracy', 'colorAccuracy'),
            'placement_accuracy': ('placement_accuracy', 'placementAccuracy'),
            'delivery_timeliness': ('delivery_timeliness', 'deliveryTimeliness'),
            'sewing_quality': ('sewing_quality', 'sewingQuality', 'work_quality', 'workQuality'),
            'overlock_cleanliness': ('overlock_cleanliness', 'overlockCleanliness', 'finishing_quality', 'finishingQuality'),
            'size_compliance': ('size_compliance', 'sizeCompliance'),
            'finishing_quality': ('finishing_quality', 'finishingQuality'),
            'work_quality': ('work_quality', 'workQuality'),
        }

        for key, _label in defs:
            if key in raw_map and raw_map.get(key) not in (None, ''):
                scores[key] = self._parse_rating(raw_map, key)
                explicit_any = True
                continue
            found_top = False
            for alias in camel_aliases.get(key, (key,)):
                if alias in data and data.get(alias) not in (None, ''):
                    scores[key] = self._parse_rating(data, alias)
                    if alias not in ('delivery_timeliness', 'deliveryTimeliness', 'work_quality', 'workQuality', 'finishing_quality', 'finishingQuality'):
                        explicit_any = True
                    found_top = True
                    break
            if not found_top:
                if key in base_existing and base_existing.get(key) not in (None, ''):
                    scores[key] = self._parse_rating(base_existing, key)
                elif key == 'delivery_timeliness':
                    scores[key] = delivery_timeliness
                elif key in ('print_quality', 'sewing_quality', 'work_quality', 'color_accuracy', 'placement_accuracy', 'size_compliance'):
                    scores[key] = work_quality
                elif key in ('overlock_cleanliness', 'finishing_quality'):
                    scores[key] = finishing_quality
                else:
                    scores[key] = 5

        # مزامنة الحقول التاريخية مع القيم المخصصة (مع احترام القيم الممررة صراحة للتوافقية).
        synced_delivery = scores.get('delivery_timeliness', delivery_timeliness)
        if stage == 'printing':
            synced_work = scores.get('print_quality', work_quality)
            if 'finishing_quality' in data or 'finishingQuality' in data:
                synced_finishing = finishing_quality
            else:
                synced_finishing = round((scores.get('color_accuracy', synced_work) + scores.get('placement_accuracy', synced_work)) / 2.0)
        elif stage == 'sewing':
            synced_work = scores.get('sewing_quality', work_quality)
            synced_finishing = scores.get('overlock_cleanliness', finishing_quality)
        else:
            synced_work = scores.get('work_quality', work_quality)
            synced_finishing = scores.get('finishing_quality', finishing_quality)

        final_scores = scores if explicit_any or base_existing else scores
        return final_scores, synced_delivery, synced_work, synced_finishing

    def create(self, request, *args, **kwargs):
        data = request.data or {}
        profile = getattr(request, 'user_profile', None)

        print_dispatch = resolve_by_id(
            PrintDispatch, data.get('print_dispatch_id') or data.get('printDispatchId')
        )
        sewing_dispatch = resolve_by_id(
            SewingDispatch, data.get('sewing_dispatch_id') or data.get('sewingDispatchId')
        )
        finishing_record = resolve_by_id(
            FinishingRecord, data.get('finishing_record_id') or data.get('finishingRecordId')
        )
        assembly_stage_record = resolve_by_id(
            AssemblyStageRecord,
            data.get('assembly_stage_record_id') or data.get('assemblyStageRecordId'),
        )

        model = resolve_by_id(ModelItem, data.get('model_id') or data.get('modelId'))
        if not model:
            if print_dispatch:
                model = print_dispatch.model
            elif sewing_dispatch:
                model = sewing_dispatch.model
            elif finishing_record:
                model = finishing_record.model
            elif assembly_stage_record:
                model = assembly_stage_record.model
        if not model:
            return Response({'detail': 'الموديل مطلوب لتسجيل التقييم'}, status=status.HTTP_400_BAD_REQUEST)

        stage = str(data.get('stage') or '').strip().lower()
        if stage == 'packaging':
            stage = 'packing'
        if not stage:
            if print_dispatch:
                stage = 'printing'
            elif finishing_record:
                stage = 'finishing'
            elif assembly_stage_record:
                stage = 'ironing' if assembly_stage_record.stage == 'ironing' else 'packing'
            else:
                stage = 'sewing'
        if stage not in WORKSHOP_EVALUATION_STAGE_KEYS:
            return Response(
                {'detail': 'فئة التقييم غير صحيحة (المتاح: printing / sewing / finishing / ironing / packing)'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        workshop_name = str(
            data.get('workshop_name')
            or data.get('workshopName')
            or (print_dispatch.print_house if print_dispatch else '')
            or (sewing_dispatch.workshop_name if sewing_dispatch else '')
            or (finishing_record.vendor_name if finishing_record else '')
            or (assembly_stage_record.vendor_name if assembly_stage_record else '')
            or ''
        ).strip()
        workshop = resolve_workshop_link(data, workshop_name)
        if not workshop:
            if print_dispatch and print_dispatch.workshop_id:
                workshop = print_dispatch.workshop
            elif sewing_dispatch and sewing_dispatch.workshop_id:
                workshop = sewing_dispatch.workshop
            elif finishing_record and finishing_record.workshop_id:
                workshop = finishing_record.workshop
            elif assembly_stage_record and assembly_stage_record.workshop_id:
                workshop = assembly_stage_record.workshop
        if not workshop_name and workshop:
            workshop_name = workshop.name
        if not workshop_name:
            return Response({'detail': 'اسم الورشة أو المطبعة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            raw_delivery = self._parse_rating(data, 'delivery_timeliness', 'deliveryTimeliness')
            raw_work = self._parse_rating(data, 'work_quality', 'workQuality')
            raw_finishing = self._parse_rating(data, 'finishing_quality', 'finishingQuality')
            criteria_scores, delivery_timeliness, work_quality, finishing_quality = self._extract_criteria_scores(
                data, stage, raw_delivery, raw_work, raw_finishing
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        notes = str(data.get('notes') or '').strip()
        evaluated_by = (
            str(data.get('evaluated_by') or data.get('evaluatedBy') or '').strip()
            or (profile.real_name if profile and not is_sudo_account(profile) else '')
            or 'مسؤول التشغيل'
        )

        # Upsert عند التقييم لنفس الإرسالية حتى لا تتكرر التقييمات.
        existing = None
        if print_dispatch:
            existing = WorkshopEvaluation.objects.filter(print_dispatch=print_dispatch).first()
        elif sewing_dispatch:
            existing = WorkshopEvaluation.objects.filter(sewing_dispatch=sewing_dispatch).first()
        elif finishing_record:
            existing = WorkshopEvaluation.objects.filter(finishing_record=finishing_record).first()
        elif assembly_stage_record:
            existing = WorkshopEvaluation.objects.filter(assembly_stage_record=assembly_stage_record).first()

        if existing:
            existing.workshop = workshop
            existing.workshop_name = workshop_name
            existing.stage = stage
            existing.delivery_timeliness = delivery_timeliness
            existing.work_quality = work_quality
            existing.finishing_quality = finishing_quality
            existing.criteria_scores = criteria_scores
            existing.notes = notes
            existing.evaluated_by = evaluated_by
            existing.save()
            obj = existing
            http_status = status.HTTP_200_OK
        else:
            obj = WorkshopEvaluation.objects.create(
                client_id=data.get('id') or data.get('client_id'),
                workshop=workshop,
                workshop_name=workshop_name,
                stage=stage,
                model=model,
                print_dispatch=print_dispatch,
                sewing_dispatch=sewing_dispatch,
                finishing_record=finishing_record,
                assembly_stage_record=assembly_stage_record,
                delivery_timeliness=delivery_timeliness,
                work_quality=work_quality,
                finishing_quality=finishing_quality,
                criteria_scores=criteria_scores,
                notes=notes,
                evaluated_by=evaluated_by,
            )
            http_status = status.HTTP_201_CREATED

        criteria_defs = get_workshop_criteria_defs(stage)
        resolved = obj.get_resolved_criteria_scores()
        audit_summary = '، '.join(f"{label} {resolved.get(key, 5)}/5" for key, label in criteria_defs)
        set_audit_meta(
            request,
            section='تقييم الورش',
            action_type='update' if existing else 'create',
            target_name=f"{workshop_name} ({model.model_code})",
            details=(
                f"تقييم {WORKSHOP_EVALUATION_STAGE_LABELS.get(stage, stage)} ({workshop_name}) لموديل {model.model_code}: "
                f"{audit_summary} (المتوسط {obj.overall_score}/5)"
            ),
            changes=[
                {'field': key, 'label': label, 'old': '—', 'new': f'{resolved.get(key, 5)}/5'}
                for key, label in criteria_defs
            ],
        )
        return Response(WorkshopEvaluationSerializer(obj, context={'request': request}).data, status=http_status)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data or {}
        try:
            raw_delivery = self._parse_rating(data, 'delivery_timeliness', 'deliveryTimeliness', default=obj.delivery_timeliness)
            raw_work = self._parse_rating(data, 'work_quality', 'workQuality', default=obj.work_quality)
            raw_finishing = self._parse_rating(data, 'finishing_quality', 'finishingQuality', default=obj.finishing_quality)
            criteria_scores, delivery_timeliness, work_quality, finishing_quality = self._extract_criteria_scores(
                data, obj.stage, raw_delivery, raw_work, raw_finishing, existing_scores=obj.criteria_scores
            )
            obj.delivery_timeliness = delivery_timeliness
            obj.work_quality = work_quality
            obj.finishing_quality = finishing_quality
            obj.criteria_scores = criteria_scores
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if 'notes' in data:
            obj.notes = str(data.get('notes') or '').strip()
        obj.save()
        return Response(WorkshopEvaluationSerializer(obj, context={'request': request}).data)


class DozenProductionViewSet(BasePermViewSet):
    """
    قسم الدست (Dozens Packing):
      - GET  /api/dozens/
      - POST /api/dozens/start/               ({ model_id })
      - POST /api/dozens/<run_id>/record-batch/ ({ dozens_count, extra_pieces?, notes? })
      - POST /api/dozens/<run_id>/toggle-shelve/ ({ shelved, note? })
    """
    queryset = DozenProductionRun.objects.select_related(
        'model', 'model__factory', 'started_by'
    ).prefetch_related('logs', 'logs__recorded_by')
    serializer_class = DozenProductionRunSerializer
    permission_classes = [CanAccessDozensPacking]
    # M-01: منع التعديل/الحذف المباشر وحصر العمليات عبر start / record-batch / toggle-shelve.
    http_method_names = ['get', 'post', 'head', 'options']

    def create(self, request, *args, **kwargs):
        return Response(
            {'detail': 'استخدم المسار /api/dozens/start/ لبدء تشغيل الدست.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @staticmethod
    def _is_model_ready_for_dozens(model: ModelItem) -> bool:
        """هل الموديل جاهز لدخول تصنيع الدست؟"""
        if model.is_deleted:
            return False
        if model.status in ('مخزن الإنتاج التام', 'مكتمل الإنتاج'):
            return False
        if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
            pieces = list(model.routing_pieces.all())
            if pieces:
                doz_ord = ROUTING_STAGE_ORDER_MAP.get('dozens', 10)
                has_dozens_piece = False
                for p in pieces:
                    cur_step = get_piece_current_step(p)
                    if cur_step is None:
                        continue
                    if cur_step.stage_key == 'dozens':
                        has_dozens_piece = True
                    elif ROUTING_STAGE_ORDER_MAP.get(cur_step.stage_key, 0) < doz_ord:
                        return False
                if has_dozens_piece:
                    return True
        if model.status == 'جاهز للدَست':
            return True
        raw_stages = model.part_stages if isinstance(model.part_stages, dict) else {}
        if raw_stages:
            stages = [st for st in raw_stages.values() if st]
            if stages and all(st == 'dest' for st in stages):
                return True
        return False

    def _serialize_ready_model(self, model: ModelItem) -> dict:
        factory_obj = getattr(model, 'factory', None)
        actual_pieces = compute_after_sewing_actual_pieces(model)
        exp_dozens, exp_rem = split_dozens_and_pieces(actual_pieces)
        clean_img = clean_public_image_url(model.image)
        return {
            'id': get_ext_id(model),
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
            'actual_pieces': actual_pieces,
            'expected_dozens': exp_dozens,
            'expected_remainder_pieces': exp_rem,
            'created_at': model.created_at.isoformat() if model.created_at else '',
            'after_sewing_matrix': build_after_sewing_matrix(model),
        }

    def list(self, request, *args, **kwargs):
        try:
            req_ctx = {'request': request, 'include_matrix': True}
            runs = list(self.get_queryset().filter(model__is_deleted=False))

            in_progress = []
            shelved = []
            completed = []
            for run in runs:
                serialized = DozenProductionRunSerializer(run, context=req_ctx).data
                if run.completed_at is not None:
                    completed.append(serialized)
                elif run.is_temporarily_shelved:
                    shelved.append(serialized)
                else:
                    in_progress.append(serialized)

            candidate_models = (
                ModelItem.objects.filter(is_deleted=False, dozen_run__isnull=True)
                .select_related('factory')
                .prefetch_related('routing_pieces', 'routing_pieces__steps')
                .order_by('-updated_at', '-id')
            )
            ready = [
                self._serialize_ready_model(m)
                for m in candidate_models
                if self._is_model_ready_for_dozens(m)
            ]

            return Response({
                'ready': ready,
                'in_progress': in_progress,
                'shelved': shelved,
                'completed': completed,
                'summary': {
                    'ready_count': len(ready),
                    'in_progress_count': len(in_progress),
                    'shelved_count': len(shelved),
                    'completed_count': len(completed),
                },
            })
        except Exception:
            logger.exception('Unexpected error in DozenProductionViewSet.list')
            raise

    @action(detail=False, methods=['post'], url_path='start')
    def start(self, request):
        try:
            data = request.data if isinstance(request.data, dict) else {}
            raw_model_id = (
                data.get('model_id')
                or data.get('modelId')
                or data.get('model')
                or data.get('id')
            )
            raw_model_code = str(data.get('model_code') or data.get('modelCode') or '').strip()
            if raw_model_id in (None, '') and not raw_model_code:
                return Response({'detail': 'يرجى تحديد الموديل (model_id)'}, status=status.HTTP_400_BAD_REQUEST)

            target_model = resolve_by_id(ModelItem, raw_model_id) if raw_model_id not in (None, '') else None
            if target_model is None and raw_model_code:
                target_model = ModelItem.objects.filter(
                    is_deleted=False, model_code__iexact=raw_model_code
                ).first()
            if not target_model or target_model.is_deleted:
                return Response({'detail': 'الموديل غير موجود'}, status=status.HTTP_404_NOT_FOUND)

            try:
                assert_model_not_blocked_for_stage(target_model, 'dozens')
            except ModelStageBlockedError as exc:
                return stage_blocked_response(exc)

            actor = _safe_actor_user(request)
            operator_name = safe_actor_name(actor, fallback='مسؤول الدست')
            now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

            with transaction.atomic():
                # ملاحظة PostgreSQL الحرجة: لا نستخدم select_related على علاقات قابلة للـ NULL (مثل factory)
                # مع select_for_update() لتجنّب NotSupportedError (LEFT OUTER JOIN + FOR UPDATE).
                model = ModelItem.objects.select_for_update().get(pk=target_model.pk)
                if DozenProductionRun.objects.filter(model=model).exists():
                    return Response(
                        {'detail': 'تم إدخال هذا الموديل لتصنيع الدست بالفعل'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                actual_pieces = max(0, int(compute_after_sewing_actual_pieces(model) or 0))
                run = DozenProductionRun.objects.create(
                    model=model,
                    started_by=actor,
                    actual_pieces=actual_pieces,
                )

                if model.status not in ('مخزن الإنتاج التام', 'مكتمل الإنتاج'):
                    model.status = 'جاهز للدَست'
                    model._skip_timeline_signal = True
                    model.save(update_fields=['status', 'updated_at'])

                exp_dozens, exp_rem = split_dozens_and_pieces(actual_pieces)
                ModelTimeline.objects.create(
                    model=model,
                    stage='قسم الدَست',
                    title='دخول الموديل لتصنيع الدست',
                    notes=(
                        f"تم إدخال الموديل ({model.model_code}) لتصنيع الدست — "
                        f"العدد الفعلي بعد المكن: {actual_pieces} قطعة "
                        f"({exp_dozens} دستة و {exp_rem} قطعة)"
                    ),
                    user=operator_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'dozens_start',
                        'run_id': get_ext_id(run),
                        'actual_pieces': actual_pieces,
                        'expected_dozens': exp_dozens,
                        'expected_remainder_pieces': exp_rem,
                    },
                )

            self._audit_created_instance = run
            set_audit_meta(
                request,
                section='قسم الدست',
                action_type='create',
                target_name=model.model_code,
                details=(
                    f"إدخال الموديل ({model.model_code}) لتصنيع الدست — "
                    f"العدد الفعلي: {actual_pieces} قطعة ({exp_dozens} دستة و {exp_rem} قطعة)"
                ),
            )
            try:
                from .views_chat import emit_chat_bot_alert
                emit_chat_bot_alert(
                    'stage_ready',
                    f"📦 دخول مرحلة الدَست: تم إدخال الموديل {model.model_code} لقسم الدست بعدد {actual_pieces} قطعة ({exp_dozens} دستة و {exp_rem} قطعة).",
                    model_item=model,
                )
            except Exception:
                pass
            run = self.get_queryset().get(pk=run.pk)
            return Response(
                DozenProductionRunSerializer(run, context={'request': request, 'include_matrix': True}).data,
                status=status.HTTP_201_CREATED,
            )
        except Exception:
            logger.exception(
                'Unexpected error in DozenProductionViewSet.start (payload=%r)',
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='record-batch')
    def record_batch(self, request, pk=None):
        try:
            target_run = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}

            try:
                dozens_count = int(data.get('dozens_count', 0) or 0)
            except (TypeError, ValueError):
                return Response({'detail': 'عدد الدست يجب أن يكون رقماً صحيحاً'}, status=status.HTTP_400_BAD_REQUEST)
            try:
                extra_pieces = int(data.get('extra_pieces', 0) or 0)
            except (TypeError, ValueError):
                return Response({'detail': 'القطع الإضافية يجب أن تكون رقماً صحيحاً'}, status=status.HTTP_400_BAD_REQUEST)

            if dozens_count < 0:
                return Response({'detail': 'عدد الدست لا يمكن أن يكون سالباً'}, status=status.HTTP_400_BAD_REQUEST)
            if extra_pieces < 0 or extra_pieces > 11:
                return Response(
                    {'detail': 'القطع الإضافية يجب أن تكون بين 0 و 11 قطعة'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            total_pieces = dozens_count * 12 + extra_pieces
            if total_pieces <= 0:
                return Response(
                    {'detail': 'يجب تسجيل دستة واحدة أو قطعة إضافية واحدة على الأقل'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            notes = str(data.get('notes') or '').strip()
            actor = _safe_actor_user(request)
            operator_name = safe_actor_name(actor, fallback='مسؤول الدست')
            now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

            with transaction.atomic():
                # تجنّب LEFT OUTER JOIN مع FOR UPDATE على PostgreSQL (لا ننضم لـ factory أو started_by هنا).
                run = (
                    DozenProductionRun.objects.select_for_update(of=('self',))
                    .select_related('model')
                    .get(pk=target_run.pk)
                )
                model = ModelItem.objects.select_for_update().get(pk=run.model_id)

                batch = DozenProductionLog.objects.create(
                    run=run,
                    dozens_count=dozens_count,
                    extra_pieces=extra_pieces,
                    total_pieces=total_pieces,
                    recorded_by=actor,
                    notes=notes,
                )

                # تغذية مخزن الإنتاج التام تلقائياً وفوراً من أول دستة تُقفل
                stock, _created = FinishedGoodsStock.objects.select_for_update().get_or_create(
                    model=model,
                    defaults={'description': default_model_description(model)},
                )
                old_received = int(stock.total_received_pieces or 0)
                stock.total_received_pieces = old_received + total_pieces
                if not stock.description:
                    stock.description = default_model_description(model)
                stock.save(update_fields=['total_received_pieces', 'description', 'updated_at'])

                completed_pieces = sum(run.logs.values_list('total_pieces', flat=True))
                became_completed = False
                if run.actual_pieces > 0 and completed_pieces >= run.actual_pieces:
                    if run.completed_at is None:
                        run.completed_at = timezone.now()
                        became_completed = True
                    run.is_temporarily_shelved = False
                    run.save(update_fields=['completed_at', 'is_temporarily_shelved', 'updated_at'])

                    if (getattr(model, 'routing_mode', None) or 'legacy') == 'custom':
                        advance_custom_model_pieces_at_stage(model, 'dozens')
                    set_all_part_stages(model, 'completed', save=False)
                    model.status = 'مخزن الإنتاج التام'
                    model._skip_timeline_signal = True
                    model.save(update_fields=['part_stages', 'status', 'updated_at'])

                rem_pieces = max(0, int(run.actual_pieces or 0) - completed_pieces)
                rem_doz, rem_extra = split_dozens_and_pieces(rem_pieces)
                tl_notes = (
                    f"تم تسجيل دفعة دست: {dozens_count} دستة"
                    + (f" و {extra_pieces} قطعة" if extra_pieces else '')
                    + f" ({total_pieces} قطعة) — الإجمالي المجمّع: {completed_pieces} قطعة"
                    + f" — المتبقي: {rem_doz} دستة و {rem_extra} قطعة"
                )
                if became_completed:
                    tl_notes += ' | اكتمل تصنيع الدست بالكامل وتم الترحيل لمخزن الإنتاج التام'
                if notes:
                    tl_notes += f" | ملاحظات: {notes}"

                ModelTimeline.objects.create(
                    model=model,
                    stage='قسم الدَست',
                    title=f"تسجيل دفعة دست ({dozens_count} دستة" + (f" + {extra_pieces}" if extra_pieces else '') + ")",
                    notes=tl_notes,
                    user=operator_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'dozens_record_batch',
                        'run_id': get_ext_id(run),
                        'batch_id': get_ext_id(batch),
                        'dozens_count': dozens_count,
                        'extra_pieces': extra_pieces,
                        'total_pieces': total_pieces,
                        'completed_pieces': completed_pieces,
                        'remaining_pieces': rem_pieces,
                        'finished_goods_received': stock.total_received_pieces,
                        'completed': bool(run.completed_at),
                    },
                )

            set_audit_meta(
                request,
                section='قسم الدست',
                action_type='transaction',
                target_name=model.model_code,
                details=(
                    f"تسجيل دفعة دست للموديل ({model.model_code}): {dozens_count} دستة و {extra_pieces} قطعة "
                    f"({total_pieces} قطعة) — رصيد مخزن الإنتاج التام أصبح {stock.total_received_pieces} قطعة"
                ),
                changes=[
                    {'field': 'dozens_batch', 'label': 'دفعة الدست المسجلة', 'old': '—', 'new': f'{dozens_count} دستة و {extra_pieces} قطعة ({total_pieces} قطعة)'},
                    {'field': 'total_received_pieces', 'label': 'وارد مخزن الإنتاج التام', 'old': str(old_received), 'new': str(stock.total_received_pieces)},
                ],
            )

            refreshed_run = self.get_queryset().get(pk=run.pk)
            refreshed_stock = FinishedGoodsStock.objects.select_related(
                'model', 'model__factory'
            ).get(pk=stock.pk)
            payload = DozenProductionRunSerializer(
                refreshed_run, context={'request': request, 'include_matrix': True}
            ).data
            payload['batch'] = DozenProductionLogSerializer(batch, context={'request': request}).data
            payload['finished_goods_stock'] = FinishedGoodsStockSerializer(
                refreshed_stock, context={'request': request}
            ).data
            return Response(payload, status=status.HTTP_201_CREATED)
        except Exception:
            logger.exception(
                'Unexpected error in DozenProductionViewSet.record_batch (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise

    @action(detail=True, methods=['post'], url_path='toggle-shelve')
    def toggle_shelve(self, request, pk=None):
        try:
            target_run = self.get_object()
            data = request.data if isinstance(request.data, dict) else {}
            if 'shelved' not in data:
                return Response({'detail': 'يرجى تحديد حالة التنزيل المؤقت (shelved)'}, status=status.HTTP_400_BAD_REQUEST)

            shelved = parse_bool_flag(data.get('shelved'), default=False)
            note = str(data.get('note') or '').strip()
            actor = _safe_actor_user(request)
            operator_name = safe_actor_name(actor, fallback='مسؤول الدست')
            now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

            with transaction.atomic():
                run = (
                    DozenProductionRun.objects.select_for_update(of=('self',))
                    .select_related('model')
                    .get(pk=target_run.pk)
                )
                if run.completed_at is not None and shelved:
                    return Response(
                        {'detail': 'لا يمكن تنزيل موديل مكتمل الدست مؤقتاً'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                old_shelved = bool(run.is_temporarily_shelved)
                run.is_temporarily_shelved = shelved
                if shelved:
                    run.shelved_at = timezone.now()
                    if note or 'note' in data:
                        run.shelved_note = note
                else:
                    run.shelved_at = None
                    if 'note' in data:
                        run.shelved_note = note
                run.save(update_fields=['is_temporarily_shelved', 'shelved_at', 'shelved_note', 'updated_at'])

                action_label = 'تنزيل مؤقت (عجز معلّق)' if shelved else 'إعادة للتشغيل في الدست'
                ModelTimeline.objects.create(
                    model=run.model,
                    stage='قسم الدَست',
                    title=action_label,
                    notes=f"{action_label} للموديل ({run.model.model_code})" + (f" | {note}" if note else ''),
                    user=operator_name,
                    timestamp_str=now_str,
                    details={
                        'phase_type': 'dozens_toggle_shelve',
                        'run_id': get_ext_id(run),
                        'shelved': shelved,
                        'note': run.shelved_note,
                    },
                )

            set_audit_meta(
                request,
                section='قسم الدست',
                action_type='status_change',
                target_name=run.model.model_code,
                details=(
                    f"{'تنزيل مؤقت' if shelved else 'إعادة للتشغيل'} للموديل ({run.model.model_code}) في قسم الدست"
                    + (f" — ملاحظة: {run.shelved_note}" if run.shelved_note else '')
                ),
                changes=[
                    {
                        'field': 'is_temporarily_shelved',
                        'label': 'حالة التشغيل',
                        'old': 'منزّل مؤقتاً' if old_shelved else 'قيد التشغيل',
                        'new': 'منزّل مؤقتاً' if shelved else 'قيد التشغيل',
                    }
                ],
            )
            refreshed_run = self.get_queryset().get(pk=run.pk)
            return Response(
                DozenProductionRunSerializer(
                    refreshed_run, context={'request': request, 'include_matrix': True}
                ).data
            )
        except Exception:
            logger.exception(
                'Unexpected error in DozenProductionViewSet.toggle_shelve (pk=%r, payload=%r)',
                pk,
                getattr(request, 'data', None),
            )
            raise


class FinishingRecordOpsViewSet(viewsets.ViewSet):
    """
    نقاط نهاية عمليات التشطيب التفاعلية:
      - GET  /api/finishing-records/workers/            قائمة عمال التشغيل/التشطيب الآمنة (بدون رواتب أو رقم قومي)
      - GET  /api/finishing-records/<id>/daily-logs/    جلب أيام وسطور إنتاج العمال اليومي لسجل تشطيب
      - PUT  /api/finishing-records/<id>/daily-logs/    حفظ/استبدال يوم كامل (لا يمسح كاش /api/state/)
      - POST /api/finishing-records/<id>/toggle-reminder/ تبديل تذكير الإنتاج اليومي (لا يمسح كاش /api/state/)
    """
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'assembly_packaging'
    lookup_value_regex = r'[^/]+'

    _PRIORITY_DEPARTMENTS = frozenset({'crow', 'finishing', 'production', 'operations'})
    _SECONDARY_DEPARTMENTS = frozenset({'ironing', 'packaging', 'sewing', 'cutting', 'sorting_control'})
    _PRIORITY_KEYWORDS = ('تشغيل', 'تشطيب')
    _SECONDARY_KEYWORDS = ('عمال', 'تشطيب', 'مكوا', 'تغليف', 'تعبئ', 'خياط')

    @staticmethod
    def _serialize_entry(entry: FinishingDailyProductionEntry) -> dict:
        return {
            'id': entry.pk,
            'employee_id': entry.employee_id,
            'worker_name': entry.worker_name or '',
            'color_name': entry.color_name or '',
            'size_name': entry.size_name or '',
            'quantity': int(getattr(entry, 'quantity', 0) or 0),
            'is_quantity_manual': bool(getattr(entry, 'is_quantity_manual', False)),
            'stage_task': entry.stage_task or '',
            'notes': entry.notes or '',
            'sort_order': int(entry.sort_order or 0),
        }

    @staticmethod
    def _parse_entry_quantity(raw_val):
        if raw_val in (None, ''):
            return None
        if isinstance(raw_val, bool):
            return 0
        try:
            return max(0, int(float(raw_val)))
        except (TypeError, ValueError):
            return 0

    @staticmethod
    def _parse_bool_manual(raw_val) -> bool:
        if isinstance(raw_val, str):
            return raw_val.strip().lower() in ('1', 'true', 'yes', 'on')
        return bool(raw_val)

    @staticmethod
    def _record_date_bounds(record: FinishingRecord):
        today = timezone.localdate()
        start_date = record.entry_date
        if not start_date:
            if record.created_at:
                start_date = timezone.localtime(record.created_at).date()
            else:
                start_date = today
        end_date = record.actual_exit_date or today
        if end_date < start_date:
            end_date = start_date
        return start_date, end_date

    @staticmethod
    def _build_available_dates(start_date: date, end_date: date, max_days: int = 120) -> list:
        span = (end_date - start_date).days + 1
        effective_start = start_date
        if span > max_days:
            effective_start = end_date - timedelta(days=max_days - 1)
        out = []
        cur = effective_start
        while cur <= end_date:
            out.append(cur.isoformat())
            cur += timedelta(days=1)
        return out

    @action(detail=False, methods=['get'], url_path='workers')
    def workers(self, request):
        """Returns active operational/crew/finishing HR employees without exposing salary or PII."""
        qs = (
            HREmployee.objects.filter(is_active=True)
            .select_related('job')
            .only('id', 'employee_code', 'name', 'job__title', 'job__department')
        )
        candidates = []
        for emp in qs:
            dept = (emp.job.department if emp.job_id and emp.job else '') or ''
            dept_lower = dept.strip().lower()
            dept_label = HR_DEPARTMENT_LABELS.get(dept, dept) if dept else ''
            job_title = (emp.job.title if emp.job_id and emp.job else '') or ''
            combined_text = f"{job_title} {dept_label}".strip()

            if dept_lower in ('crow', 'finishing') or any(kw in combined_text for kw in self._PRIORITY_KEYWORDS):
                priority = 0
            elif dept_lower in self._PRIORITY_DEPARTMENTS:
                priority = 1
            elif dept_lower in self._SECONDARY_DEPARTMENTS or any(kw in combined_text for kw in self._SECONDARY_KEYWORDS):
                priority = 2
            else:
                continue

            candidates.append((
                priority,
                (emp.name or '').strip(),
                emp.pk,
                {
                    'id': emp.pk,
                    'employee_code': emp.employee_code or '',
                    'name': emp.name or '',
                    'job_title': job_title,
                    'department': dept,
                    'department_label': dept_label,
                },
            ))

        candidates.sort(key=lambda item: (item[0], item[1], item[2]))
        return Response([item[3] for item in candidates])

    @action(detail=True, methods=['get', 'put'], url_path='daily-logs')
    def daily_logs(self, request, pk=None):
        record = resolve_by_id(FinishingRecord, pk)
        if not record:
            return Response({'detail': 'سجل التشطيب غير موجود'}, status=status.HTTP_404_NOT_FOUND)
        record = (
            FinishingRecord.objects.select_related('model')
            .filter(pk=record.pk)
            .first()
        )
        if not record:
            return Response({'detail': 'سجل التشطيب غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        matrix = build_model_piece_color_size_matrix(
            record.model,
            part_type=record.part_type or '',
            routing_group_id=record.routing_group_id,
            routing_piece_id=record.routing_piece_id,
            batch_pieces_count=int(record.pieces_count or 0),
        )

        if request.method == 'GET':
            start_date, end_date = self._record_date_bounds(record)
            available_dates = self._build_available_dates(start_date, end_date)
            entries_qs = (
                FinishingDailyProductionEntry.objects.filter(finishing_record=record)
                .order_by('work_date', 'sort_order', 'id')
            )
            days_map = {}
            for entry in entries_qs:
                key = entry.work_date.isoformat()
                days_map.setdefault(key, []).append(self._serialize_entry(entry))
            return Response({
                'finishing_record_id': get_ext_id(record),
                'model_id': get_ext_id(record.model),
                'model_code': record.model.model_code,
                'piece_label': record.piece_label or record.get_part_type_display(),
                'entry_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'daily_log_reminder_enabled': bool(record.daily_log_reminder_enabled),
                'available_dates': available_dates,
                'days': days_map,
                'color_size_matrix': matrix,
            })

        # PUT: idempotent full-day replacement for a single work_date
        from django.db.models import Count as _Count
        from .cache_version import bump_cache_version

        data = request.data if isinstance(request.data, dict) else {}
        raw_work_date = data.get('work_date') or data.get('workDate') or ''
        parsed_date = parse_date(str(raw_work_date).strip()[:10]) if raw_work_date else None
        if parsed_date is None:
            return Response({'detail': 'تاريخ اليوم (work_date) غير صالح'}, status=status.HTTP_400_BAD_REQUEST)

        start_date, _end_date = self._record_date_bounds(record)
        today = timezone.localdate()
        if parsed_date < start_date:
            return Response(
                {'detail': f'لا يمكن تسجيل إنتاج بتاريخ ({parsed_date.isoformat()}) قبل تاريخ دخول التشطيب ({start_date.isoformat()})'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if parsed_date > today:
            return Response(
                {'detail': f'لا يمكن تسجيل إنتاج لتاريخ مستقبلي ({parsed_date.isoformat()})'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_entries = data.get('entries')
        if raw_entries is None:
            raw_entries = []
        if not isinstance(raw_entries, list):
            return Response({'detail': 'قائمة سطور الإنتاج (entries) غير صالحة'}, status=status.HTTP_400_BAD_REQUEST)

        actor = _safe_actor_user(request)
        actor_name = safe_actor_name(actor, fallback='مسؤول التشطيب')

        cleaned_rows = []
        for idx, item in enumerate(raw_entries):
            if not isinstance(item, dict):
                continue
            worker_name = str(item.get('worker_name') or item.get('workerName') or '').strip()[:150]
            if not worker_name:
                continue
            raw_emp_id = item.get('employee_id') if 'employee_id' in item else item.get('employeeId')
            emp_obj = resolve_by_id(HREmployee, raw_emp_id) if raw_emp_id not in (None, '') else None
            c_name = str(item.get('color_name') or item.get('colorName') or '').strip()[:120]
            s_name = str(item.get('size_name') or item.get('sizeName') or '').strip()[:60]
            raw_manual = (
                item.get('is_quantity_manual')
                if 'is_quantity_manual' in item
                else item.get('isQuantityManual', False)
            )
            is_manual = self._parse_bool_manual(raw_manual)
            raw_qty = self._parse_entry_quantity(item.get('quantity'))
            auto_qty = resolve_auto_quantity(matrix, c_name, s_name)
            if is_manual:
                resolved_qty = raw_qty if raw_qty is not None else auto_qty
            else:
                if auto_qty > 0:
                    resolved_qty = auto_qty
                elif raw_qty is not None and raw_qty > 0:
                    resolved_qty = raw_qty
                else:
                    resolved_qty = 0
            cleaned_rows.append({
                'employee': emp_obj,
                'worker_name': worker_name,
                'color_name': c_name,
                'size_name': s_name,
                'quantity': resolved_qty,
                'is_quantity_manual': is_manual,
                'stage_task': str(item.get('stage_task') or item.get('stageTask') or '').strip()[:160],
                'notes': str(item.get('notes') or '').strip(),
                'sort_order': len(cleaned_rows),
            })

        with transaction.atomic():
            locked_rec = (
                FinishingRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            FinishingDailyProductionEntry.objects.filter(
                finishing_record=locked_rec,
                work_date=parsed_date,
            ).delete()
            created_objs = []
            for row in cleaned_rows:
                created_objs.append(
                    FinishingDailyProductionEntry(
                        finishing_record=locked_rec,
                        work_date=parsed_date,
                        employee=row['employee'],
                        worker_name=row['worker_name'],
                        color_name=row['color_name'],
                        size_name=row['size_name'],
                        quantity=row['quantity'],
                        is_quantity_manual=row['is_quantity_manual'],
                        stage_task=row['stage_task'],
                        notes=row['notes'],
                        sort_order=row['sort_order'],
                        updated_by=actor_name,
                    )
                )
            if created_objs:
                FinishingDailyProductionEntry.objects.bulk_create(created_objs)

            saved_entries = list(
                FinishingDailyProductionEntry.objects.filter(
                    finishing_record=locked_rec,
                    work_date=parsed_date,
                ).order_by('sort_order', 'id')
            )
            agg = FinishingDailyProductionEntry.objects.filter(
                finishing_record=locked_rec
            ).aggregate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )

        bump_cache_version('notifications')
        piece_lbl = locked_rec.piece_label or locked_rec.get_part_type_display() or locked_rec.part_type
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"حفظ سجل إنتاج عمال التشطيب يوم {parsed_date.isoformat()} للموديل "
                f"{locked_rec.model.model_code} [{piece_lbl}] ({len(saved_entries)} صف)"
            ),
            include_sudo=True,
        )
        return Response({
            'finishing_record_id': get_ext_id(locked_rec),
            'work_date': parsed_date.isoformat(),
            'entries': [self._serialize_entry(e) for e in saved_entries],
            'logged_days_count': int(agg.get('days') or 0),
            'total_logged_entries': int(agg.get('entries') or 0),
        })

    @action(detail=True, methods=['post'], url_path='toggle-reminder')
    def toggle_reminder(self, request, pk=None):
        from .cache_version import bump_cache_version

        record = resolve_by_id(FinishingRecord, pk)
        if not record:
            return Response({'detail': 'سجل التشطيب غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        data = request.data if isinstance(request.data, dict) else {}
        has_enabled = 'enabled' in data and data.get('enabled') is not None

        with transaction.atomic():
            locked_rec = (
                FinishingRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            if has_enabled:
                raw_en = data.get('enabled')
                if isinstance(raw_en, str):
                    new_enabled = raw_en.strip().lower() in ('1', 'true', 'yes', 'on')
                else:
                    new_enabled = bool(raw_en)
            else:
                new_enabled = not bool(locked_rec.daily_log_reminder_enabled)

            # Use queryset .update(...) so FinishingRecord post_save signal does NOT bust /api/state/.
            FinishingRecord.objects.filter(pk=locked_rec.pk).update(
                daily_log_reminder_enabled=new_enabled,
                updated_at=timezone.now(),
            )

        bump_cache_version('notifications')
        piece_lbl = locked_rec.piece_label or locked_rec.get_part_type_display() or locked_rec.part_type
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"{'تفعيل' if new_enabled else 'إيقاف'} تذكير تسجيل إنتاج التشطيب اليومي "
                f"للموديل {locked_rec.model.model_code} [{piece_lbl}]"
            ),
            include_sudo=True,
        )
        return Response({
            'id': get_ext_id(locked_rec),
            'daily_log_reminder_enabled': bool(new_enabled),
        })

    @action(detail=True, methods=['get', 'put', 'patch'], url_path='defects')
    def defects(self, request, pk=None):
        """
        GET  /api/finishing-records/<id>/defects/  جلب مصفوفة التصاليح والهوالك والعواجز الحالية + الألوان والمقاسات
        PUT/PATCH /api/finishing-records/<id>/defects/  حفظ/تحديث المصفوفة وحساب الإجماليات تلقائياً في أي وقت
        """
        record = resolve_by_id(FinishingRecord, pk)
        if not record:
            return Response({'detail': 'سجل التشطيب غير موجود'}, status=status.HTTP_404_NOT_FOUND)
        record = (
            FinishingRecord.objects.select_related('model')
            .filter(pk=record.pk)
            .first()
        )
        if not record:
            return Response({'detail': 'سجل التشطيب غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        if request.method == 'GET':
            matrix = build_model_piece_color_size_matrix(
                record.model,
                part_type=record.part_type or '',
                routing_group_id=record.routing_group_id,
                routing_piece_id=record.routing_piece_id,
                batch_pieces_count=int(record.pieces_count or 0),
            )
            return Response({
                'finishing_record_id': get_ext_id(record),
                'model_id': get_ext_id(record.model),
                'model_code': record.model.model_code,
                'piece_label': record.piece_label or record.get_part_type_display(),
                'pieces_count': int(record.pieces_count or 0),
                'defects_matrix': record.defects_matrix if isinstance(record.defects_matrix, dict) else {},
                'total_repairs': int(record.total_repairs or 0),
                'total_scrap': int(record.total_scrap or 0),
                'total_shortages': int(record.total_shortages or 0),
                'color_size_matrix': matrix,
            })

        data = request.data if isinstance(request.data, dict) else {}
        raw_matrix = (
            data.get('defects_matrix')
            if 'defects_matrix' in data
            else data.get('defectsMatrix', data if ('cells' in data or 'shortages' in data) else {})
        )
        if raw_matrix is None:
            raw_matrix = {}
        if not isinstance(raw_matrix, dict):
            return Response({'detail': 'بيانات مصفوفة التصاليح والهوالك غير صالحة'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            locked_rec = (
                FinishingRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            locked_rec.defects_matrix = raw_matrix
            locked_rec.save()

        piece_lbl = locked_rec.piece_label or locked_rec.get_part_type_display() or locked_rec.part_type
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"تحديث جدول التصاليح والهوالك والعواجز للموديل {locked_rec.model.model_code} [{piece_lbl}] — "
                f"تصاليح: {locked_rec.total_repairs} | هالك: {locked_rec.total_scrap} | عواجز: {locked_rec.total_shortages}"
            ),
            include_sudo=True,
        )
        return Response({
            'finishingRecord': FinishingRecordSerializer(locked_rec, context={'request': request}).data,
            'defects_matrix': locked_rec.defects_matrix or {},
            'total_repairs': int(locked_rec.total_repairs or 0),
            'total_scrap': int(locked_rec.total_scrap or 0),
            'total_shortages': int(locked_rec.total_shortages or 0),
        })


class AssemblyRecordOpsViewSet(viewsets.ViewSet):
    """
    نقاط نهاية عمليات المكواة والتعبئة والتغليف التفاعلية:
      - GET  /api/assembly-records/workers/?stage=ironing|packing  قائمة عمال التشغيل الآمنة (بدون رواتب أو PII)
      - GET  /api/assembly-records/<id>/daily-logs/                أيام وسطور الإنتاج اليومي + مصفوفة اللون × المقاس
      - PUT  /api/assembly-records/<id>/daily-logs/                حفظ/استبدال يوم كامل (لا يمسح كاش /api/state/)
      - POST /api/assembly-records/<id>/toggle-reminder/           تبديل تذكير الإنتاج اليومي (لا يمسح كاش /api/state/)
    """
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'assembly_packaging'
    lookup_value_regex = r'[^/]+'

    _SECONDARY_DEPARTMENTS = frozenset({
        'crow', 'finishing', 'ironing', 'packaging', 'production', 'operations',
        'sewing', 'cutting', 'sorting_control',
    })

    @staticmethod
    def _serialize_entry(entry: AssemblyDailyProductionEntry) -> dict:
        return {
            'id': entry.pk,
            'employee_id': entry.employee_id,
            'worker_name': entry.worker_name or '',
            'color_name': entry.color_name or '',
            'size_name': entry.size_name or '',
            'quantity': int(getattr(entry, 'quantity', 0) or 0),
            'is_quantity_manual': bool(getattr(entry, 'is_quantity_manual', False)),
            'stage_task': entry.stage_task or '',
            'notes': entry.notes or '',
            'sort_order': int(entry.sort_order or 0),
        }

    @staticmethod
    def _record_date_bounds(record: AssemblyStageRecord):
        today = timezone.localdate()
        start_date = record.entry_date
        if not start_date:
            if record.created_at:
                start_date = timezone.localtime(record.created_at).date()
            else:
                start_date = today
        end_date = record.actual_exit_date or today
        if end_date < start_date:
            end_date = start_date
        return start_date, end_date

    @action(detail=False, methods=['get'], url_path='workers')
    def workers(self, request):
        """Returns active operational HR employees prioritized for ironing or packaging without salary/PII."""
        stage_param = str(request.query_params.get('stage') or '').strip().lower()
        if stage_param == 'packing':
            stage_param = 'packaging'

        if stage_param == 'ironing':
            exact_depts = {'ironing'}
            exact_keywords = ('مكوا', 'كي')
        elif stage_param == 'packaging':
            exact_depts = {'packaging'}
            exact_keywords = ('تعبئ', 'تغليف', 'أمبالاج', 'امبالاج')
        else:
            exact_depts = {'ironing', 'packaging'}
            exact_keywords = ('مكوا', 'تغليف', 'تعبئ')

        crew_depts = {'crow'}
        mid_depts = {'finishing', 'ironing', 'packaging', 'production', 'operations'}
        sec_keywords = ('عمال', 'تشطيب', 'مكوا', 'تغليف', 'تعبئ', 'خياط', 'تشغيل')

        qs = (
            HREmployee.objects.filter(is_active=True)
            .select_related('job')
            .only('id', 'employee_code', 'name', 'job__title', 'job__department')
        )
        candidates = []
        for emp in qs:
            dept = (emp.job.department if emp.job_id and emp.job else '') or ''
            dept_lower = dept.strip().lower()
            dept_label = HR_DEPARTMENT_LABELS.get(dept, dept) if dept else ''
            job_title = (emp.job.title if emp.job_id and emp.job else '') or ''
            combined_text = f"{job_title} {dept_label}".strip()

            if dept_lower in exact_depts or any(kw in combined_text for kw in exact_keywords):
                priority = 0
            elif dept_lower in crew_depts:
                priority = 1
            elif dept_lower in mid_depts:
                priority = 2
            elif dept_lower in self._SECONDARY_DEPARTMENTS or any(kw in combined_text for kw in sec_keywords):
                priority = 3
            else:
                continue

            candidates.append((
                priority,
                (emp.name or '').strip(),
                emp.pk,
                {
                    'id': emp.pk,
                    'employee_code': emp.employee_code or '',
                    'name': emp.name or '',
                    'job_title': job_title,
                    'department': dept,
                    'department_label': dept_label,
                },
            ))

        candidates.sort(key=lambda item: (item[0], item[1], item[2]))
        return Response([item[3] for item in candidates])

    @action(detail=True, methods=['get', 'put'], url_path='daily-logs')
    def daily_logs(self, request, pk=None):
        record = resolve_by_id(AssemblyStageRecord, pk)
        if not record:
            return Response({'detail': 'سجل المرحلة غير موجود'}, status=status.HTTP_404_NOT_FOUND)
        record = (
            AssemblyStageRecord.objects.select_related('model')
            .filter(pk=record.pk)
            .first()
        )
        if not record:
            return Response({'detail': 'سجل المرحلة غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        is_ironing = record.stage == 'ironing'
        stage_title = 'المكواة' if is_ironing else 'التعبئة والتغليف'
        batch_pcs = int(record.pieces_count or 0) or int(record.expected_pieces or 0)
        matrix = build_model_piece_color_size_matrix(
            record.model,
            part_type=(record.part_type or '') if is_ironing else '',
            routing_group_id=record.routing_group_id if is_ironing else None,
            routing_piece_id=record.routing_piece_id if is_ironing else None,
            batch_pieces_count=batch_pcs,
        )
        piece_lbl = (
            (record.piece_label or record.get_part_type_display() or record.part_type or 'قطعة')
            if is_ironing
            else 'الموديل بالكامل'
        )

        if request.method == 'GET':
            start_date, end_date = self._record_date_bounds(record)
            available_dates = FinishingRecordOpsViewSet._build_available_dates(start_date, end_date)
            entries_qs = (
                AssemblyDailyProductionEntry.objects.filter(assembly_record=record)
                .order_by('work_date', 'sort_order', 'id')
            )
            days_map = {}
            for entry in entries_qs:
                key = entry.work_date.isoformat()
                days_map.setdefault(key, []).append(self._serialize_entry(entry))
            return Response({
                'assembly_record_id': get_ext_id(record),
                'finishing_record_id': get_ext_id(record),
                'stage': record.stage,
                'model_id': get_ext_id(record.model),
                'model_code': record.model.model_code,
                'piece_label': piece_lbl,
                'entry_date': start_date.isoformat(),
                'end_date': end_date.isoformat(),
                'daily_log_reminder_enabled': bool(record.daily_log_reminder_enabled),
                'available_dates': available_dates,
                'days': days_map,
                'color_size_matrix': matrix,
            })

        # PUT: idempotent full-day replacement for a single work_date
        from django.db.models import Count as _Count
        from .cache_version import bump_cache_version

        data = request.data if isinstance(request.data, dict) else {}
        raw_work_date = data.get('work_date') or data.get('workDate') or ''
        parsed_date = parse_date(str(raw_work_date).strip()[:10]) if raw_work_date else None
        if parsed_date is None:
            return Response({'detail': 'تاريخ اليوم (work_date) غير صالح'}, status=status.HTTP_400_BAD_REQUEST)

        start_date, _end_date = self._record_date_bounds(record)
        today = timezone.localdate()
        if parsed_date < start_date:
            return Response(
                {'detail': f'لا يمكن تسجيل إنتاج بتاريخ ({parsed_date.isoformat()}) قبل تاريخ دخول {stage_title} ({start_date.isoformat()})'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if parsed_date > today:
            return Response(
                {'detail': f'لا يمكن تسجيل إنتاج لتاريخ مستقبلي ({parsed_date.isoformat()})'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_entries = data.get('entries')
        if raw_entries is None:
            raw_entries = []
        if not isinstance(raw_entries, list):
            return Response({'detail': 'قائمة سطور الإنتاج (entries) غير صالحة'}, status=status.HTTP_400_BAD_REQUEST)

        actor = _safe_actor_user(request)
        actor_name = safe_actor_name(actor, fallback=f'مسؤول {stage_title}')

        cleaned_rows = []
        for item in raw_entries:
            if not isinstance(item, dict):
                continue
            worker_name = str(item.get('worker_name') or item.get('workerName') or '').strip()[:150]
            if not worker_name:
                continue
            raw_emp_id = item.get('employee_id') if 'employee_id' in item else item.get('employeeId')
            emp_obj = resolve_by_id(HREmployee, raw_emp_id) if raw_emp_id not in (None, '') else None
            c_name = str(item.get('color_name') or item.get('colorName') or '').strip()[:120]
            s_name = str(item.get('size_name') or item.get('sizeName') or '').strip()[:60]
            raw_manual = (
                item.get('is_quantity_manual')
                if 'is_quantity_manual' in item
                else item.get('isQuantityManual', False)
            )
            is_manual = FinishingRecordOpsViewSet._parse_bool_manual(raw_manual)
            raw_qty = FinishingRecordOpsViewSet._parse_entry_quantity(item.get('quantity'))
            auto_qty = resolve_auto_quantity(matrix, c_name, s_name)
            if is_manual:
                resolved_qty = raw_qty if raw_qty is not None else auto_qty
            else:
                if auto_qty > 0:
                    resolved_qty = auto_qty
                elif raw_qty is not None and raw_qty > 0:
                    resolved_qty = raw_qty
                else:
                    resolved_qty = 0

            cleaned_rows.append({
                'employee': emp_obj,
                'worker_name': worker_name,
                'color_name': c_name,
                'size_name': s_name,
                'quantity': resolved_qty,
                'is_quantity_manual': is_manual,
                'stage_task': str(item.get('stage_task') or item.get('stageTask') or '').strip()[:160],
                'notes': str(item.get('notes') or '').strip(),
                'sort_order': len(cleaned_rows),
            })

        with transaction.atomic():
            locked_rec = (
                AssemblyStageRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            AssemblyDailyProductionEntry.objects.filter(
                assembly_record=locked_rec,
                work_date=parsed_date,
            ).delete()
            created_objs = [
                AssemblyDailyProductionEntry(
                    assembly_record=locked_rec,
                    work_date=parsed_date,
                    employee=row['employee'],
                    worker_name=row['worker_name'],
                    color_name=row['color_name'],
                    size_name=row['size_name'],
                    quantity=row['quantity'],
                    is_quantity_manual=row['is_quantity_manual'],
                    stage_task=row['stage_task'],
                    notes=row['notes'],
                    sort_order=row['sort_order'],
                    updated_by=actor_name,
                )
                for row in cleaned_rows
            ]
            if created_objs:
                AssemblyDailyProductionEntry.objects.bulk_create(created_objs)

            saved_entries = list(
                AssemblyDailyProductionEntry.objects.filter(
                    assembly_record=locked_rec,
                    work_date=parsed_date,
                ).order_by('sort_order', 'id')
            )
            agg = AssemblyDailyProductionEntry.objects.filter(
                assembly_record=locked_rec
            ).aggregate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )

        bump_cache_version('notifications')
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"حفظ سجل إنتاج عمال {stage_title} يوم {parsed_date.isoformat()} للموديل "
                f"{locked_rec.model.model_code} [{piece_lbl}] ({len(saved_entries)} صف)"
            ),
            include_sudo=True,
        )
        return Response({
            'assembly_record_id': get_ext_id(locked_rec),
            'finishing_record_id': get_ext_id(locked_rec),
            'stage': locked_rec.stage,
            'work_date': parsed_date.isoformat(),
            'entries': [self._serialize_entry(e) for e in saved_entries],
            'logged_days_count': int(agg.get('days') or 0),
            'total_logged_entries': int(agg.get('entries') or 0),
        })

    @action(detail=True, methods=['post'], url_path='toggle-reminder')
    def toggle_reminder(self, request, pk=None):
        from .cache_version import bump_cache_version

        record = resolve_by_id(AssemblyStageRecord, pk)
        if not record:
            return Response({'detail': 'سجل المرحلة غير موجود'}, status=status.HTTP_404_NOT_FOUND)

        data = request.data if isinstance(request.data, dict) else {}
        has_enabled = 'enabled' in data and data.get('enabled') is not None

        with transaction.atomic():
            locked_rec = (
                AssemblyStageRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            if has_enabled:
                raw_en = data.get('enabled')
                if isinstance(raw_en, str):
                    new_enabled = raw_en.strip().lower() in ('1', 'true', 'yes', 'on')
                else:
                    new_enabled = bool(raw_en)
            else:
                new_enabled = not bool(locked_rec.daily_log_reminder_enabled)

            # Use queryset .update(...) so AssemblyStageRecord post_save signal does NOT bust /api/state/.
            AssemblyStageRecord.objects.filter(pk=locked_rec.pk).update(
                daily_log_reminder_enabled=new_enabled,
                updated_at=timezone.now(),
            )

        bump_cache_version('notifications')
        is_ironing = locked_rec.stage == 'ironing'
        stage_title = 'المكواة' if is_ironing else 'التعبئة والتغليف'
        piece_lbl = (
            (locked_rec.piece_label or locked_rec.get_part_type_display() or locked_rec.part_type or 'قطعة')
            if is_ironing
            else 'الموديل بالكامل'
        )
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"{'تفعيل' if new_enabled else 'إيقاف'} تذكير تسجيل إنتاج {stage_title} اليومي "
                f"للموديل {locked_rec.model.model_code} [{piece_lbl}]"
            ),
            include_sudo=True,
        )
        return Response({
            'id': get_ext_id(locked_rec),
            'daily_log_reminder_enabled': bool(new_enabled),
        })

    @action(detail=True, methods=['get', 'put', 'patch'], url_path='packaging-variance')
    def packaging_variance(self, request, pk=None):
        """
        GET  /api/assembly-stages/<id>/packaging-variance/
             يرجع الحسابات المتوقعة (expected_breakdown) لكل (لون × مقاس) مع القيم الفعلية المحفوظة.
        PUT / PATCH /api/assembly-stages/<id>/packaging-variance/
             يحفظ/يحدّث مصفوفة فروق وبواقي التعبئة والتغليف ويعيد حساب الإجماليات تلقائياً.
        """
        record = resolve_by_id(AssemblyStageRecord, pk)
        if not record:
            return Response({'detail': 'سجل المرحلة غير موجود'}, status=status.HTTP_404_NOT_FOUND)
        record = (
            AssemblyStageRecord.objects.select_related('model')
            .filter(pk=record.pk)
            .first()
        )
        if not record:
            return Response({'detail': 'سجل المرحلة غير موجود'}, status=status.HTTP_404_NOT_FOUND)
        if record.stage != 'packaging':
            return Response(
                {'detail': 'مصفوفة فروق وبواقي التعبئة متاحة لسجلات مرحلة التعبئة والتغليف فقط'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if request.method == 'GET':
            expected_breakdown = compute_packaging_expected_breakdown(record.model)
            return Response({
                'assembly_record_id': get_ext_id(record),
                'model_id': get_ext_id(record.model),
                'model_code': record.model.model_code,
                'stage': record.stage,
                'pieces_count': int(record.pieces_count or 0) or int(expected_breakdown.get('total_expected_sets') or 0),
                'expected_breakdown': expected_breakdown,
                'packaging_variance_matrix': (
                    record.packaging_variance_matrix
                    if isinstance(record.packaging_variance_matrix, dict)
                    else {}
                ),
                'total_packed_sets': int(record.total_packed_sets or 0),
                'total_actual_leftover': int(record.total_actual_leftover or 0),
                'total_variance_diff': int(record.total_variance_diff or 0),
            })

        data = request.data if isinstance(request.data, dict) else {}
        raw_matrix = (
            data.get('packaging_variance_matrix')
            if 'packaging_variance_matrix' in data
            else data.get(
                'packagingVarianceMatrix',
                data if ('cells' in data) else {},
            )
        )
        if raw_matrix is None:
            raw_matrix = {}
        if not isinstance(raw_matrix, dict):
            return Response(
                {'detail': 'بيانات مصفوفة فروق وبواقي التعبئة والتغليف غير صالحة'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            locked_rec = (
                AssemblyStageRecord.objects.select_for_update(of=('self',))
                .select_related('model')
                .get(pk=record.pk)
            )
            expected_breakdown = compute_packaging_expected_breakdown(locked_rec.model)
            exp_map = {
                (color.lower(), size.lower()): int(cell.get('expected_sets') or 0)
                for color, size_map in (expected_breakdown.get('cells') or {}).items()
                for size, cell in (size_map or {}).items()
            }
            locked_rec._expected_sets_map_override = exp_map
            locked_rec.packaging_variance_matrix = raw_matrix
            locked_rec.save()
            if hasattr(locked_rec, '_expected_sets_map_override'):
                delattr(locked_rec, '_expected_sets_map_override')

        diff_val = int(locked_rec.total_variance_diff or 0)
        diff_str = f'+{diff_val}' if diff_val > 0 else str(diff_val)
        log_action(
            request,
            section='الأسمبلي والأمبالاج',
            action_type='update',
            target_name=locked_rec.model.model_code,
            details=(
                f"تحديث فروق وبواقي التعبئة والتغليف للموديل {locked_rec.model.model_code} — "
                f"المعبّأ فعلياً: {locked_rec.total_packed_sets} | البواقي الفعلية: {locked_rec.total_actual_leftover} | "
                f"صافي الفرق: {diff_str}"
            ),
            include_sudo=True,
        )
        return Response({
            'assemblyStageRecord': AssemblyStageRecordSerializer(locked_rec, context={'request': request}).data,
            'expected_breakdown': expected_breakdown,
            'packaging_variance_matrix': locked_rec.packaging_variance_matrix or {},
            'total_packed_sets': int(locked_rec.total_packed_sets or 0),
            'total_actual_leftover': int(locked_rec.total_actual_leftover or 0),
            'total_variance_diff': int(locked_rec.total_variance_diff or 0),
        })




