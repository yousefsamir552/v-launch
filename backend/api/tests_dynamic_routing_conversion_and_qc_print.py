"""اختبارات إنشاء الموديل بخط السير الإلزامي واشتقاق تكوين القطع، والتحويل الآمن من Legacy إلى Dynamic Routing."""
import uuid

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    Accessory,
    AccessoryTransaction,
    AuditLog,
    CuttingRecord,
    Fabric,
    FabricColor,
    FabricTransaction,
    ModelAccessory,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    PrintDispatch,
    QCRecord,
    Role,
    SewingDispatch,
    UserProfile,
)


def _linear_canvas(stage_keys):
    nodes = [
        {'id': f'n{i + 1}', 'stage_key': sk, 'x': 80 + i * 200, 'y': 140}
        for i, sk in enumerate(stage_keys)
    ]
    edges = [
        {'id': f'e{i + 1}', 'from': f'n{i + 1}', 'to': f'n{i + 2}', 'is_loop': False, 'loop_count': 0}
        for i in range(len(stage_keys) - 1)
    ]
    return {'nodes': nodes, 'edges': edges}


class DynamicRoutingCreationAndConversionTests(TestCase):
    def setUp(self):
        self.design_role = Role.objects.create(
            name='مصمم رئيسي تحويل',
            permissions_json={'design_view': True, 'design_edit': True},
            rank_level=2,
        )
        self.designer = UserProfile.objects.create(
            username='designer_conv',
            real_name='مصمم التحويل',
            role=self.design_role,
            rank_level=2,
            is_active=True,
            auth_token=f'tok-{uuid.uuid4().hex}',
        )
        self.sudo_user = UserProfile.objects.create(
            username='sudo_conv',
            real_name='المدير الأعلى',
            is_sudo=True,
            rank_level=0,
            is_active=True,
            auth_token=f'tok-{uuid.uuid4().hex}',
        )
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.designer.auth_token}')
        self.sudo_client = APIClient()
        self.sudo_client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.sudo_user.auth_token}')

    def test_create_custom_model_without_legacy_composition_derives_composition(self):
        # 1) طقم تيشيرت + بنطلون بدون تمرير garment_composition -> يُشتق تلقائياً two_pieces
        payload_two = {
            'groups': [
                {'temp_id': 'g1', 'name': 'تيشيرت', 'garment_type': 'tshirt', 'sort_order': 0},
                {'temp_id': 'g2', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 1},
            ],
            'pieces': [
                {
                    'name': 'صدر',
                    'group_id': 'g1',
                    'sort_order': 0,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'qc_before_print', 'printing', 'sewing']),
                },
                {
                    'name': 'بنطلون',
                    'group_id': 'g2',
                    'sort_order': 1,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing']),
                },
            ],
        }
        res_two = self.client.post(
            '/api/models/',
            {
                'model_code': 'CONV-NEW-2PC',
                'model_type': 'أولادي',
                'target_cut_quantity': 200,
                'routing_mode': 'custom',
                'routing_payload': payload_two,
            },
            format='json',
        )
        self.assertEqual(res_two.status_code, status.HTTP_201_CREATED, res_two.data)
        self.assertEqual(res_two.data['routing_mode'], 'custom')
        self.assertEqual(res_two.data['garment_composition'], 'two_pieces')
        self.assertEqual(res_two.data['garment_parts'], ['shirt', 'pants'])

        # 2) بنطلون فقط بدون تمرير garment_composition -> يُشتق تلقائياً pants_only
        payload_pants = {
            'groups': [{'temp_id': 'g1', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 0}],
            'pieces': [
                {
                    'name': 'بنطلون',
                    'group_id': 'g1',
                    'sort_order': 0,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing', 'dozens']),
                }
            ],
        }
        res_pants = self.client.post(
            '/api/models/',
            {
                'model_code': 'CONV-NEW-PANTS',
                'target_cut_quantity': 150,
                'routing_mode': 'custom',
                'routing_payload': payload_pants,
            },
            format='json',
        )
        self.assertEqual(res_pants.status_code, status.HTTP_201_CREATED, res_pants.data)
        self.assertEqual(res_pants.data['garment_composition'], 'pants_only')
        self.assertEqual(res_pants.data['garment_parts'], ['pants'])

        # 3) رفض routing_mode='custom' بدون routing_payload أو بدون مجموعات/قطع صالحة
        res_missing = self.client.post(
            '/api/models/',
            {'model_code': 'CONV-BAD-1', 'routing_mode': 'custom'},
            format='json',
        )
        self.assertEqual(res_missing.status_code, status.HTTP_400_BAD_REQUEST)

        res_no_group = self.client.post(
            '/api/models/',
            {
                'model_code': 'CONV-BAD-2',
                'routing_mode': 'custom',
                'routing_payload': {
                    'groups': [],
                    'pieces': [{'name': 'تيشيرت', 'group_id': None, 'sort_order': 0, 'canvas_layout': _linear_canvas(['design', 'cutting'])}],
                },
            },
            format='json',
        )
        self.assertEqual(res_no_group.status_code, status.HTTP_400_BAD_REQUEST)

    def _seed_legacy_model_with_progress(self, code='LEG-PROG-1'):
        fabric = Fabric.objects.create(name='ميلتون', unit='كجم')
        color = FabricColor.objects.create(
            fabric=fabric, color_name='أسود', color_code='BLK', price_per_unit=100, quantity=85.0
        )
        accessory = Accessory.objects.create(
            name='تيكيت منسوج', code='LBL-1', price_per_unit=2, current_stock=900
        )
        model = ModelItem.objects.create(
            model_code=code,
            model_type='أولادي',
            status='العد قبل الطباعة',
            routing_mode='legacy',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'qc_before_print', 'pants': 'cutting'},
            total_cut_pieces=120,
            cut_shirt_pieces=120,
            cut_pants_pieces=120,
        )
        FabricTransaction.objects.create(
            color=color,
            fabric=fabric,
            model=model,
            model_code_ref=code,
            operation='deduct',
            amount=15.0,
            notes='صرف للقص',
        )
        AccessoryTransaction.objects.create(
            accessory=accessory,
            accessory_code=accessory.code,
            accessory_name=accessory.name,
            model=model,
            model_code_ref=code,
            operation='deduct',
            amount=100,
            notes='صرف إكسسوار',
        )
        model_acc = ModelAccessory.objects.create(
            model=model,
            target_type='shirt',
            piece_consumption=1,
            planned_quantity=100,
            accessory_id_ref=accessory.client_id,
            accessory_name=accessory.name,
            is_issued=True,
            issued_quantity=100,
            issued_to='المكن',
            issued_at='2026-12-01 10:00',
            issued_by='أمين المخزن',
        )
        CuttingRecord.objects.create(
            model=model,
            part_type='shirt',
            cutter_name='محمد القص',
            fabric_color='أسود',
            layers_count=10,
            pieces_per_layer=12,
            layer_weight=15.0,
            pieces_count=120,
        )
        QCRecord.objects.create(
            model=model,
            part_type='shirt',
            stage='before_print',
            color_name='أسود',
            size='L',
            counted_pieces=118,
            defect_pieces=2,
        )
        return model, color, accessory, model_acc

    def _proposed_routing_payload(self):
        return {
            'groups': [
                {'temp_id': 'g_shirt', 'name': 'تيشيرت', 'garment_type': 'tshirt', 'sort_order': 0},
                {'temp_id': 'g_pants', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 1},
            ],
            'pieces': [
                {
                    'name': 'صدر',
                    'group_id': 'g_shirt',
                    'sort_order': 0,
                    'canvas_layout': _linear_canvas([
                        'design',
                        'cutting',
                        'qc_before_print',
                        'printing',
                        'qc_after_print',
                        'sewing',
                        'finishing',
                        'dozens',
                    ]),
                },
                {
                    'name': 'بنطلون',
                    'group_id': 'g_pants',
                    'sort_order': 1,
                    'canvas_layout': _linear_canvas([
                        'design',
                        'cutting',
                        'sewing',
                        'finishing',
                        'dozens',
                    ]),
                },
            ],
        }

    def test_reset_and_refund_conversion_restores_inventory_and_clears_records(self):
        model, color, accessory, model_acc = self._seed_legacy_model_with_progress('LEG-REFUND-1')
        payload = self._proposed_routing_payload()

        preview_res = self.client.post(
            f'/api/models/{model.client_id}/routing-conversion-preview/',
            payload,
            format='json',
        )
        self.assertEqual(preview_res.status_code, status.HTTP_200_OK, preview_res.data)
        self.assertTrue(preview_res.data['is_legacy_with_progress'])
        self.assertEqual(preview_res.data['highest_reached_stage'], 'qc_before_print')
        self.assertEqual(preview_res.data['consumed_summary']['fabric_kg_used'], 15.0)
        self.assertEqual(preview_res.data['consumed_summary']['spreads_count'], 1)
        self.assertEqual(preview_res.data['consumed_summary']['issued_accessories_count'], 1)

        # تنفيذ reset_and_refund
        conv_res = self.client.post(
            f'/api/models/{model.client_id}/convert-to-dynamic-routing/',
            {
                'mode': 'reset_and_refund',
                'routing_payload': payload,
            },
            format='json',
        )
        self.assertEqual(conv_res.status_code, status.HTTP_200_OK, conv_res.data)
        self.assertEqual(conv_res.data['routing_mode'], 'custom')
        self.assertEqual(conv_res.data['conversion_mode'], 'reset_and_refund')

        # 1) المخازن مستردة ذرياً + سجل الحركات متوازن
        color.refresh_from_db()
        accessory.refresh_from_db()
        model_acc.refresh_from_db()
        self.assertEqual(color.quantity, 100.0)
        self.assertEqual(float(accessory.current_stock), 1000.0)
        self.assertFalse(model_acc.is_issued)
        self.assertEqual(model_acc.issued_quantity, 0)
        self.assertTrue(
            FabricTransaction.objects.filter(color=color, model=model, operation='add', amount=15.0).exists()
        )
        self.assertTrue(
            AccessoryTransaction.objects.filter(accessory=accessory, model=model, operation='add', amount=100).exists()
        )

        # 2) مسح السجلات القديمة وإعادة الموديل وجميع القطع للخطوة 1 (design)
        self.assertEqual(CuttingRecord.objects.filter(model=model).count(), 0)
        self.assertEqual(QCRecord.objects.filter(model=model).count(), 0)
        model.refresh_from_db()
        self.assertEqual(model.routing_mode, 'custom')
        self.assertEqual(model.status, 'مرحلة التصميم')
        self.assertEqual(model.total_cut_pieces, 0)
        for piece in ModelRoutingPiece.objects.filter(model_item=model):
            self.assertEqual(piece.current_step_index, 1)
            step1 = ModelRoutingStep.objects.get(piece=piece, step_index=1)
            self.assertEqual(step1.stage_key, 'design')

        # 3) AuditLog مسجل
        audit = AuditLog.objects.filter(
            target_name='LEG-REFUND-1',
            action_type='routing_converted_reset_refund',
        ).first()
        self.assertIsNotNone(audit)

    def test_preserve_and_place_conversion_enforces_highest_stage_cap(self):
        model, color, accessory, model_acc = self._seed_legacy_model_with_progress('LEG-PRESERVE-1')
        payload = self._proposed_routing_payload()

        preview_res = self.client.post(
            f'/api/models/{model.client_id}/routing-conversion-preview/',
            payload,
            format='json',
        )
        self.assertEqual(preview_res.status_code, status.HTTP_200_OK, preview_res.data)
        self.assertEqual(preview_res.data['highest_reached_stage'], 'qc_before_print')

        chest_preview = preview_res.data['pieces'][0]
        pants_preview = preview_res.data['pieces'][1]
        # صدر: مسموح فقط design (1), cutting (2), qc_before_print (3) — المطبعة والمكن غير مسموحين!
        self.assertEqual(
            [s['stage_key'] for s in chest_preview['allowed_steps']],
            ['design', 'cutting', 'qc_before_print'],
        )
        # بنطلون: مسموح فقط design (1), cutting (2) — المكن (step 3) أعلى من qc_before_print!
        self.assertEqual(
            [s['stage_key'] for s in pants_preview['allowed_steps']],
            ['design', 'cutting'],
        )

        # 1) محاولة وضع صدر على printing (step 4 > qc_before_print) -> يجب رفضها بـ 400
        bad_res = self.client.post(
            f'/api/models/{model.client_id}/convert-to-dynamic-routing/',
            {
                'mode': 'preserve_and_place',
                'routing_payload': payload,
                'piece_placements': [
                    {'piece_index': 0, 'piece_name': 'صدر', 'target_step_index': 4},
                    {'piece_index': 1, 'piece_name': 'بنطلون', 'target_step_index': 2},
                ],
            },
            format='json',
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)
        model.refresh_from_db()
        self.assertEqual(model.routing_mode, 'legacy')

        # 2) وضع صدر عند qc_before_print (step 3) وبنطلون عند cutting (step 2) -> ينجح مع Sudo أيضاً
        ok_res = self.sudo_client.post(
            f'/api/models/{model.client_id}/convert-to-dynamic-routing/',
            {
                'mode': 'preserve_and_place',
                'routing_payload': payload,
                'piece_placements': [
                    {'piece_index': 0, 'piece_name': 'صدر', 'target_step_index': 3},
                    {'piece_index': 1, 'piece_name': 'بنطلون', 'target_step_index': 2},
                ],
            },
            format='json',
        )
        self.assertEqual(ok_res.status_code, status.HTTP_200_OK, ok_res.data)
        self.assertEqual(ok_res.data['routing_mode'], 'custom')

        # الخامات والسجلات تبقى سليمة 100% دون أي استرداد
        color.refresh_from_db()
        accessory.refresh_from_db()
        model_acc.refresh_from_db()
        self.assertEqual(color.quantity, 85.0)
        self.assertEqual(float(accessory.current_stock), 900.0)
        self.assertTrue(model_acc.is_issued)
        self.assertEqual(CuttingRecord.objects.filter(model=model).count(), 1)
        self.assertEqual(QCRecord.objects.filter(model=model).count(), 1)

        chest_piece = ModelRoutingPiece.objects.get(model_item=model, name='صدر')
        pants_piece = ModelRoutingPiece.objects.get(model_item=model, name='بنطلون')
        self.assertEqual(chest_piece.current_step_index, 3)
        self.assertEqual(pants_piece.current_step_index, 2)

        model.refresh_from_db()
        self.assertEqual(model.routing_mode, 'custom')
        self.assertEqual(model.status, 'في القص')

        audit = AuditLog.objects.filter(
            target_name='LEG-PRESERVE-1',
            action_type='routing_converted_preserve_place',
        ).first()
        self.assertIsNotNone(audit)

    def test_preserve_and_place_auto_relinks_legacy_cutting_records_and_preserves_totals(self):
        from .services_routing import build_model_routing_summary, get_model_cutting_units

        model = ModelItem.objects.create(
            model_code='LEG-CUT-RELINK-431',
            status='في القص',
            routing_mode='legacy',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            target_cut_quantity=200,
            total_cut_pieces=150,
            cut_shirt_pieces=200,
            cut_pants_pieces=150,
        )
        shirt_cut = CuttingRecord.objects.create(
            model=model,
            spread_number=1,
            part_type='shirt',
            spreader_name='فراش 1',
            cutter_name='مقصدار 1',
            layers_count=50,
            pieces_per_layer=4,
            pieces_count=200,
            layer_weight=1.2,
        )
        pants_cut = CuttingRecord.objects.create(
            model=model,
            spread_number=2,
            part_type='pants',
            spreader_name='فراش 2',
            cutter_name='مقصدار 2',
            layers_count=50,
            pieces_per_layer=3,
            pieces_count=150,
            layer_weight=1.5,
        )
        self.assertIsNone(shirt_cut.routing_group_id)
        self.assertIsNone(pants_cut.routing_group_id)

        arabic_routing_payload = {
            'groups': [
                {'temp_id': 'g_shirt', 'name': 'تيشيرت', 'garment_type': 'custom', 'sort_order': 0},
                {'temp_id': 'g_pants', 'name': 'بنطلون', 'garment_type': 'custom', 'sort_order': 1},
            ],
            'pieces': [
                {
                    'name': 'صدر',
                    'group_id': 'g_shirt',
                    'sort_order': 0,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'qc_before_print', 'printing', 'sewing']),
                },
                {
                    'name': 'كم',
                    'group_id': 'g_shirt',
                    'sort_order': 1,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing']),
                },
                {
                    'name': 'بنطلون',
                    'group_id': 'g_pants',
                    'sort_order': 2,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing']),
                },
            ],
        }

        res = self.sudo_client.post(
            f'/api/models/{model.client_id}/convert-to-dynamic-routing/',
            {
                'mode': 'preserve_and_place',
                'routing_payload': arabic_routing_payload,
                'piece_placements': [
                    {'piece_index': 0, 'piece_name': 'صدر', 'target_step_index': 2},
                    {'piece_index': 1, 'piece_name': 'كم', 'target_step_index': 2},
                    {'piece_index': 2, 'piece_name': 'بنطلون', 'target_step_index': 2},
                ],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)

        shirt_group = ModelRoutingGroup.objects.get(model_item=model, name='تيشيرت')
        pants_group = ModelRoutingGroup.objects.get(model_item=model, name='بنطلون')

        shirt_cut.refresh_from_db()
        pants_cut.refresh_from_db()
        self.assertEqual(shirt_cut.routing_group_id, shirt_group.pk)
        self.assertIsNone(shirt_cut.routing_piece_id)
        self.assertEqual(pants_cut.routing_group_id, pants_group.pk)
        self.assertIsNone(pants_cut.routing_piece_id)

        model.refresh_from_db()
        self.assertEqual(model.cut_shirt_pieces, 200)
        self.assertEqual(model.cut_pants_pieces, 150)
        self.assertEqual(model.total_cut_pieces, 150)

        units = get_model_cutting_units(model)
        by_name = {u['name']: u for u in units}
        self.assertEqual(by_name['تيشيرت']['cut_pieces'], 200)
        self.assertEqual(by_name['تيشيرت']['spreads_count'], 1)
        self.assertEqual(by_name['بنطلون']['cut_pieces'], 150)
        self.assertEqual(by_name['بنطلون']['spreads_count'], 1)

        # محاكاة موديل محوَّل سابقاً (قبل هذا الإصلاح) حيث بقيت سجلات CuttingRecord بدون routing_group/routing_piece
        CuttingRecord.objects.filter(model=model).update(routing_group=None, routing_piece=None)
        fallback_units = get_model_cutting_units(model)
        fb_by_name = {u['name']: u for u in fallback_units}
        self.assertEqual(fb_by_name['تيشيرت']['cut_pieces'], 200)
        self.assertEqual(fb_by_name['بنطلون']['cut_pieces'], 150)

        runtime = build_model_routing_summary(model)
        rt_by_name = {g['name']: g for g in runtime['routing_groups']}
        self.assertEqual(rt_by_name['تيشيرت']['cut_pieces'], 200)
        self.assertEqual(rt_by_name['بنطلون']['cut_pieces'], 150)

        # حالة وحدة قص واحدة فقط باسم مخصص: يُربط السجل القديم بها تلقائياً عند preserve_and_place
        single_model = ModelItem.objects.create(
            model_code='LEG-SINGLE-UNIT-1',
            status='في القص',
            routing_mode='legacy',
            target_cut_quantity=100,
        )
        single_cut = CuttingRecord.objects.create(
            model=single_model,
            spread_number=1,
            part_type='single',
            spreader_name='فراش',
            cutter_name='مقصدار',
            layers_count=25,
            pieces_per_layer=4,
            pieces_count=100,
            layer_weight=1.0,
        )
        single_payload = {
            'groups': [],
            'pieces': [
                {
                    'name': 'فستان سهرة',
                    'sort_order': 0,
                    'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing']),
                }
            ],
        }
        single_res = self.sudo_client.post(
            f'/api/models/{single_model.client_id}/convert-to-dynamic-routing/',
            {
                'mode': 'preserve_and_place',
                'routing_payload': single_payload,
                'piece_placements': [
                    {'piece_index': 0, 'piece_name': 'فستان سهرة', 'target_step_index': 2},
                ],
            },
            format='json',
        )
        self.assertEqual(single_res.status_code, status.HTTP_200_OK, single_res.data)
        dress_piece = ModelRoutingPiece.objects.get(model_item=single_model, name='فستان سهرة')
        single_cut.refresh_from_db()
        self.assertIsNone(single_cut.routing_group_id)
        self.assertEqual(single_cut.routing_piece_id, dress_piece.pk)
        single_model.refresh_from_db()
        single_units = get_model_cutting_units(single_model)
        self.assertEqual(len(single_units), 1)
        self.assertEqual(single_units[0]['cut_pieces'], 100)
