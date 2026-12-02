import uuid

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    CuttingRecord,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    PrintDispatch,
    QCRecord,
    Role,
    UserProfile,
)
from .services_routing import (
    get_model_cutting_units,
    get_routing_piece_expected_quantity,
    save_model_routing,
)


def _make_role(name: str, perms=None, rank_level: int = 3) -> Role:
    return Role.objects.create(
        name=name,
        permissions_json=dict(perms or {}),
        rank_level=rank_level,
    )


def _make_user(
    username: str,
    real_name: str,
    role: Role = None,
    is_sudo: bool = False,
    rank_level: int = 3,
) -> UserProfile:
    return UserProfile.objects.create(
        username=username,
        real_name=real_name,
        role=role,
        is_sudo=is_sudo,
        rank_level=0 if is_sudo else rank_level,
        is_active=True,
        auth_token=f'tok-{uuid.uuid4().hex}',
    )


def _client_for(profile: UserProfile) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
    return client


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


def _loop_chest_canvas(loop_count=1):
    """تصميم -> قص -> عد قبل الطباعة -> طباعة [دورة 1] -> عد بعد الطباعة [دورة 1] -> طباعة/تطريز [دورة 2] -> عد بعد الطباعة [دورة 2] -> مكن"""
    return {
        'nodes': [
            {'id': 'n1', 'stage_key': 'design', 'x': 60, 'y': 140},
            {'id': 'n2', 'stage_key': 'cutting', 'x': 260, 'y': 140},
            {'id': 'n3', 'stage_key': 'qc_before_print', 'x': 460, 'y': 140},
            {'id': 'n4', 'stage_key': 'printing', 'x': 660, 'y': 140},
            {'id': 'n5', 'stage_key': 'qc_after_print', 'x': 860, 'y': 140},
            {'id': 'n6', 'stage_key': 'sewing', 'x': 1060, 'y': 140},
        ],
        'edges': [
            {'id': 'e1', 'from': 'n1', 'to': 'n2', 'is_loop': False, 'loop_count': 0},
            {'id': 'e2', 'from': 'n2', 'to': 'n3', 'is_loop': False, 'loop_count': 0},
            {'id': 'e3', 'from': 'n3', 'to': 'n4', 'is_loop': False, 'loop_count': 0},
            {'id': 'e4', 'from': 'n4', 'to': 'n5', 'is_loop': False, 'loop_count': 0},
            {'id': 'e5', 'from': 'n5', 'to': 'n6', 'is_loop': False, 'loop_count': 0},
            {'id': 'e_loop', 'from': 'n5', 'to': 'n4', 'is_loop': True, 'loop_count': loop_count},
        ],
    }


class DynamicModelRoutingPhase2Tests(TestCase):
    def setUp(self):
        self.prod_role = _make_role(
            'مدير تشغيل',
            {
                'design_view': True,
                'design_edit': True,
                'cutting_view': True,
                'cutting_edit': True,
                'qc_view': True,
                'qc_edit': True,
                'printing_view': True,
                'printing_edit': True,
                'can_add_cutting_notes': True,
                'can_add_qc_before_print_notes': True,
                'can_add_qc_after_print_notes': True,
                'can_add_printing_notes': True,
            },
            rank_level=2,
        )
        self.operator = _make_user('ops_p2', 'عمر التشغيل', role=self.prod_role, rank_level=2)
        self.sudo_user = _make_user('sudo_p2', 'مدير النظام الأعلى', is_sudo=True, rank_level=0)

        self.client = _client_for(self.operator)
        self.sudo_client = _client_for(self.sudo_user)

    def _create_factory_custom_model(self, code='RT-P2-001'):
        model = ModelItem.objects.create(
            model_code=code,
            model_type='أولادي',
            status='في القص',
            target_cut_quantity=1000,
            garment_parts=['shirt', 'pants'],
            garment_composition='two_pieces',
        )
        save_model_routing(
            model,
            {
                'groups': [
                    {'temp_id': 'g-shirt', 'name': 'تيشرت', 'garment_type': 'shirt', 'sort_order': 0},
                    {'temp_id': 'g-pants', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 1},
                ],
                'pieces': [
                    {
                        'name': 'صدر',
                        'group_id': 'g-shirt',
                        'sort_order': 0,
                        'canvas_layout': _loop_chest_canvas(loop_count=1),
                    },
                    {
                        'name': 'كم',
                        'group_id': 'g-shirt',
                        'sort_order': 1,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'qc_before_print', 'sewing']),
                    },
                    {
                        'name': 'بنطلون',
                        'group_id': 'g-pants',
                        'sort_order': 2,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'qc_before_print', 'sewing']),
                    },
                ],
            },
        )
        model.refresh_from_db()
        grp_shirt = ModelRoutingGroup.objects.get(model_item=model, name='تيشرت')
        grp_pants = ModelRoutingGroup.objects.get(model_item=model, name='بنطلون')
        piece_chest = ModelRoutingPiece.objects.get(model_item=model, name='صدر')
        piece_sleeve = ModelRoutingPiece.objects.get(model_item=model, name='كم')
        piece_pants = ModelRoutingPiece.objects.get(model_item=model, name='بنطلون')
        return model, grp_shirt, grp_pants, piece_chest, piece_sleeve, piece_pants

    def test_full_real_factory_cycle_cutting_qc_printing_loop(self):
        """
        سيناريو مصنع حقيقي كامل:
        - قص فرشة تيشرت بـ 1,000 قطعة (+ قصة فرعية 200 لا تُجمع) -> صدر وكم يتقدمان إلى qc_before_print بكمية 1,000 دون مضاعفة.
        - صدر: qc_before_print -> printing (دورة 1) -> qc_after_print (دورة 1) -> printing (دورة 2) -> qc_after_print (دورة 2) -> sewing.
        - كم: qc_before_print -> sewing مباشرة (يتخطى الطباعة).
        - سجلات الفرز لكل دورة محفوظة بشكل مستقل دون الكتابة فوق الدورة السابقة.
        """
        model, grp_shirt, grp_pants, piece_chest, piece_sleeve, piece_pants = self._create_factory_custom_model()

        # 1) التحقق من وحدات القص الفعلية
        units = get_model_cutting_units(model)
        self.assertEqual(len(units), 2)
        self.assertEqual(units[0]['name'], 'تيشرت')
        self.assertEqual(units[0]['piece_names'], ['صدر', 'كم'])
        self.assertEqual(units[1]['name'], 'بنطلون')
        self.assertEqual(units[1]['piece_names'], ['بنطلون'])

        # 2) قص فرشة تيشرت بـ 1,000 قطعة (250 راق × 4 قطع/راق)
        res_cut = self.client.post(
            '/api/cutting-records/',
            {
                'model_id': model.client_id,
                'routing_group_id': grp_shirt.pk,
                'spreader_name': 'حسن الفراش',
                'cutter_name': 'محمود المقصدار',
                'pieces_per_layer': 4,
                'layer_weight': 1.2,
                'color_layers': [
                    {'color_name': 'أحمر', 'layers_count': 150},
                    {'color_name': 'كحلي', 'layers_count': 100},
                ],
            },
            format='json',
        )
        self.assertEqual(res_cut.status_code, status.HTTP_201_CREATED, res_cut.data)
        self.assertEqual(res_cut.data['routing_group_id'], grp_shirt.pk)
        self.assertEqual(res_cut.data['part_type'], 'تيشرت')
        self.assertEqual(res_cut.data['pieces_count'], 1000)

        # إضافة قصة فرعية (is_sub_cut=True) بـ 200 قطعة — يجب ألا تُجمع على إجمالي القص أو الكمية المتوقعة
        res_sub = self.client.post(
            '/api/cutting-records/',
            {
                'model_id': model.client_id,
                'routing_group_id': grp_shirt.pk,
                'is_sub_cut': True,
                'sub_cut_label': 'قصة ياقة',
                'spreader_name': 'حسن الفراش',
                'cutter_name': 'محمود المقصدار',
                'pieces_per_layer': 2,
                'layer_weight': 0.5,
                'color_layers': [{'color_name': 'أحمر', 'layers_count': 100}],
            },
            format='json',
        )
        self.assertEqual(res_sub.status_code, status.HTTP_201_CREATED)

        model.refresh_from_db()
        # ممنوع مضاعفة عدد القطع (تيشرت يحتوي قطعتين: صدر + كم، لكن إجمالي القص = 1,000 فقط)
        self.assertEqual(model.total_cut_pieces, 1000)

        # 3) إنهاء قص مجموعة تيشرت فقط
        res_fin = self.client.post(
            f'/api/models/{model.client_id}/finish_cutting/',
            {'routing_group_id': grp_shirt.pk, 'user_name': 'محمود المقصدار'},
            format='json',
        )
        self.assertEqual(res_fin.status_code, status.HTTP_200_OK, res_fin.data)

        piece_chest.refresh_from_db()
        piece_sleeve.refresh_from_db()
        piece_pants.refresh_from_db()

        # صدر وكم تقدما إلى step 3 (qc_before_print)، بينما بنطلون ما زال في step 1 (لم يُقص بعد)
        self.assertEqual(piece_chest.current_step_index, 3)
        self.assertEqual(piece_sleeve.current_step_index, 3)
        self.assertEqual(piece_pants.current_step_index, 1)

        # الكمية المتوقعة لكل من صدر وكم = 1,000 دون مضاعفة إجمالي القص
        self.assertEqual(get_routing_piece_expected_quantity(piece_chest, 3), 1000)
        self.assertEqual(get_routing_piece_expected_quantity(piece_sleeve, 3), 1000)

        pieces_in_payload = {p['name']: p for p in res_fin.data['routing_pieces']}
        self.assertEqual(pieces_in_payload['صدر']['current_stage_key'], 'qc_before_print')
        self.assertEqual(pieces_in_payload['صدر']['expected_quantity'], 1000)
        self.assertEqual(pieces_in_payload['كم']['current_stage_key'], 'qc_before_print')
        self.assertEqual(pieces_in_payload['كم']['expected_quantity'], 1000)
        self.assertEqual(pieces_in_payload['بنطلون']['current_stage_key'], 'design')

        # 4) إتمام عد قبل الطباعة لـ «كم» (990 سليم + 10 تالف) -> ينتقل مباشرة إلى sewing (خطوة 4) متخطياً الطباعة
        res_qc_sleeve = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'before_print',
                'routing_piece_id': piece_sleeve.pk,
                'routing_step_index': 3,
                'cycle_number': 1,
                'advanceStage': True,
                'matrix_entries': [
                    {'color_name': 'أحمر', 'size': 'M', 'good_qty': 600, 'defect_qty': 5},
                    {'color_name': 'كحلي', 'size': 'L', 'good_qty': 390, 'defect_qty': 5},
                ],
            },
            format='json',
        )
        self.assertEqual(res_qc_sleeve.status_code, status.HTTP_200_OK, res_qc_sleeve.data)
        piece_sleeve.refresh_from_db()
        self.assertEqual(piece_sleeve.current_step_index, 4)
        sleeve_meta = {p['name']: p for p in res_qc_sleeve.data['model']['routing_pieces']}['كم']
        self.assertEqual(sleeve_meta['current_stage_key'], 'sewing')
        self.assertEqual(sleeve_meta['expected_quantity'], 990)

        # 5) إتمام عد قبل الطباعة لـ «صدر» (980 سليم + 20 تالف) -> ينتقل إلى printing (خطوة 4 — دورة 1)
        res_qc_chest_pre = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'before_print',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 3,
                'cycle_number': 1,
                'advanceStage': True,
                'matrix_entries': [
                    {'color_name': 'أحمر', 'size': 'M', 'good_qty': 590, 'defect_qty': 10},
                    {'color_name': 'كحلي', 'size': 'L', 'good_qty': 390, 'defect_qty': 10},
                ],
            },
            format='json',
        )
        self.assertEqual(res_qc_chest_pre.status_code, status.HTTP_200_OK, res_qc_chest_pre.data)
        piece_chest.refresh_from_db()
        self.assertEqual(piece_chest.current_step_index, 4)
        chest_meta = {p['name']: p for p in res_qc_chest_pre.data['model']['routing_pieces']}['صدر']
        self.assertEqual(chest_meta['current_stage_key'], 'printing')
        self.assertEqual(chest_meta['current_cycle_number'], 1)
        self.assertEqual(chest_meta['expected_quantity'], 980)

        # 6) إرسال «صدر» للمطبعة (دورة 1، خطوة 4) بـ 980 قطعة ثم استلامه
        res_disp1 = self.client.post(
            '/api/dispatches/',
            {
                'model_id': model.client_id,
                'shop_name': 'مطبعة النور',
                'pieces_count': 980,
                'print_type': 'سلك سكرين مائي',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 4,
                'cycle_number': 1,
                'print_location': 'صدر أمامي',
            },
            format='json',
        )
        self.assertEqual(res_disp1.status_code, status.HTTP_201_CREATED, res_disp1.data)
        self.assertEqual(res_disp1.data['routing_piece_id'], piece_chest.pk)
        self.assertEqual(res_disp1.data['routing_step_index'], 4)
        self.assertEqual(res_disp1.data['cycle_number'], 1)
        self.assertEqual(res_disp1.data['piece_label'], 'صدر')
        disp1_id = res_disp1.data['id']

        res_rec1 = self.client.post(
            f'/api/dispatches/{disp1_id}/update_status/',
            {'status': 'تم الاستلام بالمصنع', 'received_qty': 980},
            format='json',
        )
        self.assertEqual(res_rec1.status_code, status.HTTP_200_OK, res_rec1.data)
        piece_chest.refresh_from_db()
        # انتقل إلى qc_after_print (خطوة 5 — دورة 1)
        self.assertEqual(piece_chest.current_step_index, 5)
        self.assertEqual(get_routing_piece_expected_quantity(piece_chest, 5), 980)

        # 7) إتمام عد بعد الطباعة (دورة 1، خطوة 5) لـ «صدر» بـ 960 سليم + 20 تالف -> يعود تلقائياً إلى printing (خطوة 6 — دورة 2)
        res_qc_after1 = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_print',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 5,
                'cycle_number': 1,
                'advanceStage': True,
                'matrix_entries': [
                    {'color_name': 'أحمر', 'size': 'M', 'good_qty': 580, 'defect_qty': 10},
                    {'color_name': 'كحلي', 'size': 'L', 'good_qty': 380, 'defect_qty': 10},
                ],
            },
            format='json',
        )
        self.assertEqual(res_qc_after1.status_code, status.HTTP_200_OK, res_qc_after1.data)
        piece_chest.refresh_from_db()
        self.assertEqual(piece_chest.current_step_index, 6)
        chest_meta_c2 = {p['name']: p for p in res_qc_after1.data['model']['routing_pieces']}['صدر']
        self.assertEqual(chest_meta_c2['current_stage_key'], 'printing')
        self.assertEqual(chest_meta_c2['current_cycle_number'], 2)
        self.assertEqual(chest_meta_c2['expected_quantity'], 960)

        # 8) إرسال نفس القطعة «صدر» لدورة 2 (التطريز) بـ 960 قطعة ثم استلامها
        res_disp2 = self.client.post(
            '/api/dispatches/',
            {
                'model_id': model.client_id,
                'shop_name': 'ورشة تطريز الفجر',
                'pieces_count': 960,
                'print_type': 'تطريز كمبيوتر',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 6,
                'cycle_number': 2,
                'print_location': 'شعار صدر',
            },
            format='json',
        )
        self.assertEqual(res_disp2.status_code, status.HTTP_201_CREATED, res_disp2.data)
        self.assertEqual(res_disp2.data['cycle_number'], 2)
        self.assertEqual(res_disp2.data['routing_step_index'], 6)
        disp2_id = res_disp2.data['id']

        res_rec2 = self.client.post(
            f'/api/dispatches/{disp2_id}/receive/',
            {'quick_receive': True},
            format='json',
        )
        self.assertEqual(res_rec2.status_code, status.HTTP_200_OK, res_rec2.data)
        piece_chest.refresh_from_db()
        # انتقل إلى qc_after_print (خطوة 7 — دورة 2)
        self.assertEqual(piece_chest.current_step_index, 7)
        self.assertEqual(get_routing_piece_expected_quantity(piece_chest, 7), 960)

        # 9) حفظ مصفوفة عد بعد الطباعة (دورة 2، خطوة 7) عبر save_matrix (بدون ترحيل أولاً)
        #    والتحقق من عدم الكتابة فوق سجلات دورة 1
        res_save_c2 = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 7,
                'cycle_number': 2,
                'matrix_entries': [
                    {'color_name': 'أحمر', 'size': 'M', 'good_qty': 575, 'defect_qty': 5},
                    {'color_name': 'كحلي', 'size': 'L', 'good_qty': 375, 'defect_qty': 5},
                ],
            },
            format='json',
        )
        self.assertEqual(res_save_c2.status_code, status.HTTP_200_OK, res_save_c2.data)
        # لم تتقدم بعد لأن advance_stage=False
        piece_chest.refresh_from_db()
        self.assertEqual(piece_chest.current_step_index, 7)

        # التأكد من وجود سجلات دورة 1 وسجلات دورة 2 مستقلتين تماماً
        c1_recs = list(
            QCRecord.objects.filter(
                model=model, stage='after_print', routing_piece=piece_chest, cycle_number=1
            )
        )
        c2_recs = list(
            QCRecord.objects.filter(
                model=model, stage='after_print', routing_piece=piece_chest, cycle_number=2
            )
        )
        self.assertEqual(len(c1_recs), 2)
        self.assertEqual(len(c2_recs), 2)
        self.assertEqual(sum(r.counted_pieces for r in c1_recs), 960)
        self.assertEqual(sum(r.counted_pieces for r in c2_recs), 950)

        # اعتماد وترحيل دورة 2 -> يصل «صدر» أخيراً إلى sewing (خطوة 8) بكمية متوقعة 950!
        res_approve_c2 = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'routing_piece_id': piece_chest.pk,
                'routing_step_index': 7,
                'cycle_number': 2,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أحمر', 'size': 'M', 'good_qty': 575, 'defect_qty': 5},
                    {'color_name': 'كحلي', 'size': 'L', 'good_qty': 375, 'defect_qty': 5},
                ],
            },
            format='json',
        )
        self.assertEqual(res_approve_c2.status_code, status.HTTP_200_OK, res_approve_c2.data)
        piece_chest.refresh_from_db()
        self.assertEqual(piece_chest.current_step_index, 8)
        final_chest = {p['name']: p for p in res_approve_c2.data['model']['routing_pieces']}['صدر']
        self.assertEqual(final_chest['current_stage_key'], 'sewing')
        self.assertEqual(final_chest['expected_quantity'], 950)

        # التأكد من أن PrintDispatch حفظت دورتين منفصلتين لنفس القطعة «صدر»
        chest_dispatches = list(
            PrintDispatch.objects.filter(model=model, routing_piece=piece_chest).order_by('cycle_number')
        )
        self.assertEqual([(d.cycle_number, d.routing_step_index, d.pieces_count) for d in chest_dispatches], [
            (1, 4, 980),
            (2, 6, 960),
        ])

    def test_state_endpoint_returns_routing_pieces_without_n_plus_1(self):
        """التحقق من إرجاع routing_pieces و routing_groups بكفاءة في /api/state/ بدون N+1 queries."""
        for i in range(4):
            model, grp_shirt, _, _, _, _ = self._create_factory_custom_model(code=f'RT-N1-{i}')
            CuttingRecord.objects.create(
                model=model,
                spread_number=1,
                part_type='تيشرت',
                routing_group=grp_shirt,
                cutter_name='قاصص',
                pieces_count=500,
                layers_count=100,
                pieces_per_layer=5,
            )

        with CaptureQueriesContext(connection) as ctx_4:
            res_4 = self.sudo_client.get('/api/state/')
        self.assertEqual(res_4.status_code, status.HTTP_200_OK)

        # إضافة 4 موديلات أخرى بنفس البنية -> يجب ألا يزيد عدد الاستعلامات بشكل خطي (لا N+1)
        for i in range(4, 8):
            model, grp_shirt, _, _, _, _ = self._create_factory_custom_model(code=f'RT-N1-{i}')
            CuttingRecord.objects.create(
                model=model,
                spread_number=1,
                part_type='تيشرت',
                routing_group=grp_shirt,
                cutter_name='قاصص',
                pieces_count=500,
                layers_count=100,
                pieces_per_layer=5,
            )

        with CaptureQueriesContext(connection) as ctx_8:
            res_8 = self.sudo_client.get('/api/state/')
        self.assertEqual(res_8.status_code, status.HTTP_200_OK)

        # الفرق بين 4 موديلات و 8 موديلات يجب أن يكون شبه صفر (لا استعلامات لكل موديل أو قطعة)
        self.assertLessEqual(
            len(ctx_8) - len(ctx_4),
            4,
            f'Detected potential N+1 queries: 4 models={len(ctx_4)}, 8 models={len(ctx_8)}',
        )

        # التحقق من اكتمال الحقول المطلوبة داخل state.models
        sample_model = next(m for m in res_8.data['models'] if m['model_code'] == 'RT-N1-0')
        self.assertEqual(sample_model['routing_mode'], 'custom')
        self.assertEqual(len(sample_model['routing_groups']), 2)
        self.assertEqual(len(sample_model['routing_pieces']), 3)
        chest_item = next(p for p in sample_model['routing_pieces'] if p['name'] == 'صدر')
        self.assertIn('current_step_index', chest_item)
        self.assertIn('current_stage_key', chest_item)
        self.assertIn('current_cycle_number', chest_item)
        self.assertEqual(chest_item['expected_quantity'], 500)

    def test_standalone_piece_and_skip_qc_routing(self):
        """التحقق من القطعة المنفردة بدون مجموعة ومن تخطي عد قبل الطباعة مباشرة للمطبعة أو المكن."""
        model = ModelItem.objects.create(
            model_code='RT-STANDALONE-01',
            model_type='رجالي',
            status='في القص',
            target_cut_quantity=300,
        )
        save_model_routing(
            model,
            {
                'groups': [],
                'pieces': [
                    {
                        'name': 'كم مطرز',
                        'group_id': None,
                        'sort_order': 0,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'printing', 'qc_after_print', 'sewing']),
                    },
                    {
                        'name': 'جيب جانبي',
                        'group_id': None,
                        'sort_order': 1,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing']),
                    },
                ],
            },
        )
        p_sleeve = ModelRoutingPiece.objects.get(model_item=model, name='كم مطرز')
        p_pocket = ModelRoutingPiece.objects.get(model_item=model, name='جيب جانبي')

        units = get_model_cutting_units(model)
        self.assertEqual(len(units), 2)
        self.assertEqual([u['unit_type'] for u in units], ['piece', 'piece'])

        # قص للقطعتين
        r1 = self.sudo_client.post(
            '/api/cutting-records/',
            {
                'model_id': model.client_id,
                'routing_piece_id': p_sleeve.pk,
                'spreader_name': 'فراش',
                'cutter_name': 'مقصدار',
                'pieces_per_layer': 3,
                'layer_weight': 1.0,
                'color_layers': [{'color_name': 'أسود', 'layers_count': 100}],
            },
            format='json',
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)
        r2 = self.sudo_client.post(
            '/api/cutting-records/',
            {
                'model_id': model.client_id,
                'routing_piece_id': p_pocket.pk,
                'spreader_name': 'فراش',
                'cutter_name': 'مقصدار',
                'pieces_per_layer': 3,
                'layer_weight': 0.4,
                'color_layers': [{'color_name': 'أسود', 'layers_count': 100}],
            },
            format='json',
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED)

        # إنهاء قص الموديل بالكامل -> كل قطعة تنتقل لخطوتها التالية مباشرة (printing و sewing)
        r_fin = self.sudo_client.post(
            f'/api/models/{model.client_id}/finish_cutting/',
            {'user_name': 'مدير النظام'},
            format='json',
        )
        self.assertEqual(r_fin.status_code, status.HTTP_200_OK, r_fin.data)
        p_map = {p['name']: p for p in r_fin.data['routing_pieces']}
        self.assertEqual(p_map['كم مطرز']['current_stage_key'], 'printing')
        self.assertEqual(p_map['كم مطرز']['expected_quantity'], 300)
        self.assertEqual(p_map['جيب جانبي']['current_stage_key'], 'sewing')
        self.assertEqual(p_map['جيب جانبي']['expected_quantity'], 300)

    def test_legacy_model_remains_100_percent_unchanged(self):
        """القاعدة الذهبية: الموديل ذو routing_mode == 'legacy' يعمل 100% بنفس سلوكه السابق دون أي تغيير."""
        legacy = ModelItem.objects.create(
            model_code='LEG-P2-100',
            model_type='أولادي',
            status='في القص',
            target_cut_quantity=400,
            garment_parts=['shirt', 'pants'],
            garment_composition='two_pieces',
            part_stages={'shirt': 'cutting', 'pants': 'cutting'},
        )
        self.assertEqual(legacy.routing_mode, 'legacy')
        self.assertEqual(get_model_cutting_units(legacy), [])

        # قص تيشرت 400 + بنطلون 400
        for part in ('shirt', 'pants'):
            res = self.client.post(
                '/api/cutting-records/',
                {
                    'model_id': legacy.client_id,
                    'part_type': part,
                    'spreader_name': 'علي',
                    'cutter_name': 'سامي',
                    'pieces_per_layer': 4,
                    'layer_weight': 1.0,
                    'color_layers': [{'color_name': 'أبيض', 'layers_count': 100}],
                },
                format='json',
            )
            self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
            self.assertIsNone(res.data['routing_group_id'])
            self.assertIsNone(res.data['routing_piece_id'])

        legacy.refresh_from_db()
        self.assertEqual(legacy.cut_shirt_pieces, 400)
        self.assertEqual(legacy.cut_pants_pieces, 400)
        self.assertEqual(legacy.total_cut_pieces, 400)

        # إنهاء قص تيشرت فقط
        res_fc = self.client.post(
            f'/api/models/{legacy.client_id}/finish_cutting/',
            {'parts': ['shirt'], 'user_name': 'سامي'},
            format='json',
        )
        self.assertEqual(res_fc.status_code, status.HTTP_200_OK, res_fc.data)
        self.assertEqual(res_fc.data['part_stages']['shirt'], 'qc_before_print')
        self.assertEqual(res_fc.data['part_stages']['pants'], 'cutting')
        self.assertEqual(res_fc.data['routing_mode'], 'legacy')
        self.assertEqual(res_fc.data['routing_pieces'], [])

        # عد قبل الطباعة للتيشرت -> ينتقل إلى printing
        res_qc = self.client.post(
            f'/api/models/{legacy.client_id}/record_qc_count/',
            {
                'stage': 'before_print',
                'part_type': 'shirt',
                'advanceStage': True,
                'matrix_entries': [{'color_name': 'أبيض', 'size': 'M', 'good_qty': 395, 'defect_qty': 5}],
            },
            format='json',
        )
        self.assertEqual(res_qc.status_code, status.HTTP_200_OK, res_qc.data)
        self.assertEqual(res_qc.data['model']['part_stages']['shirt'], 'printing')

        # إرسال واستلام المطبعة للتيشرت -> ينتقل إلى qc_after_print
        res_pd = self.client.post(
            '/api/dispatches/',
            {
                'model_id': legacy.client_id,
                'shop_name': 'مطبعة السلام',
                'piece_type': 'shirt',
                'pieces_count': 395,
                'print_type': 'سلك سكرين مائي',
            },
            format='json',
        )
        self.assertEqual(res_pd.status_code, status.HTTP_201_CREATED, res_pd.data)
        self.assertIsNone(res_pd.data['routing_piece_id'])

        res_pr = self.client.post(
            f"/api/dispatches/{res_pd.data['id']}/receive/",
            {'quick_receive': True},
            format='json',
        )
        self.assertEqual(res_pr.status_code, status.HTTP_200_OK, res_pr.data)
        legacy.refresh_from_db()
        self.assertEqual(legacy.part_stages['shirt'], 'qc_after_print')
