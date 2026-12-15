import uuid
from datetime import date, timedelta

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AssemblyStageRecord,
    AuditLog,
    CuttingRecord,
    DozenProductionRun,
    FinishingRecord,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelStageRollbackLog,
    PackagingRequirement,
    PrintDispatch,
    QCRecord,
    Role,
    SewingDispatch,
    UserProfile,
)
from .services_routing import (
    get_sewing_ready_units,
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
        {'id': f'n{i + 1}', 'stage_key': sk, 'x': 80 + i * 180, 'y': 140}
        for i, sk in enumerate(stage_keys)
    ]
    edges = [
        {'id': f'e{i + 1}', 'from': f'n{i + 1}', 'to': f'n{i + 2}', 'is_loop': False, 'loop_count': 0}
        for i in range(len(stage_keys) - 1)
    ]
    return {'nodes': nodes, 'edges': edges}


def _chest_two_print_cycles_full_canvas():
    """
    صدر:
    1: design -> 2: cutting -> 3: qc_before_print
    -> 4: printing (1) -> 5: qc_after_print (1)
    -> 6: printing (2) -> 7: qc_after_print (2)
    -> 8: sewing -> 9: qc_after_sewing -> 10: finishing -> 11: ironing -> 12: packaging -> 13: dozens
    """
    return {
        'nodes': [
            {'id': 'n1', 'stage_key': 'design', 'x': 60, 'y': 140},
            {'id': 'n2', 'stage_key': 'cutting', 'x': 220, 'y': 140},
            {'id': 'n3', 'stage_key': 'qc_before_print', 'x': 380, 'y': 140},
            {'id': 'n4', 'stage_key': 'printing', 'x': 540, 'y': 140},
            {'id': 'n5', 'stage_key': 'qc_after_print', 'x': 700, 'y': 140},
            {'id': 'n6', 'stage_key': 'sewing', 'x': 860, 'y': 140},
            {'id': 'n7', 'stage_key': 'qc_after_sewing', 'x': 1020, 'y': 140},
            {'id': 'n8', 'stage_key': 'finishing', 'x': 1180, 'y': 140},
            {'id': 'n9', 'stage_key': 'ironing', 'x': 1340, 'y': 140},
            {'id': 'n10', 'stage_key': 'packaging', 'x': 1500, 'y': 140},
            {'id': 'n11', 'stage_key': 'dozens', 'x': 1660, 'y': 140},
        ],
        'edges': [
            {'id': 'e1', 'from': 'n1', 'to': 'n2', 'is_loop': False, 'loop_count': 0},
            {'id': 'e2', 'from': 'n2', 'to': 'n3', 'is_loop': False, 'loop_count': 0},
            {'id': 'e3', 'from': 'n3', 'to': 'n4', 'is_loop': False, 'loop_count': 0},
            {'id': 'e4', 'from': 'n4', 'to': 'n5', 'is_loop': False, 'loop_count': 0},
            {'id': 'e5', 'from': 'n5', 'to': 'n6', 'is_loop': False, 'loop_count': 0},
            {'id': 'e6', 'from': 'n6', 'to': 'n7', 'is_loop': False, 'loop_count': 0},
            {'id': 'e7', 'from': 'n7', 'to': 'n8', 'is_loop': False, 'loop_count': 0},
            {'id': 'e8', 'from': 'n8', 'to': 'n9', 'is_loop': False, 'loop_count': 0},
            {'id': 'e9', 'from': 'n9', 'to': 'n10', 'is_loop': False, 'loop_count': 0},
            {'id': 'e10', 'from': 'n10', 'to': 'n11', 'is_loop': False, 'loop_count': 0},
            {'id': 'e_loop', 'from': 'n5', 'to': 'n4', 'is_loop': True, 'loop_count': 1},
        ],
    }


def _sleeve_no_print_full_canvas():
    """
    كم (بدون طباعة):
    1: design -> 2: cutting -> 3: qc_before_print
    -> 4: sewing -> 5: qc_after_sewing -> 6: finishing -> 7: ironing -> 8: packaging -> 9: dozens
    """
    return _linear_canvas([
        'design',
        'cutting',
        'qc_before_print',
        'sewing',
        'qc_after_sewing',
        'finishing',
        'ironing',
        'packaging',
        'dozens',
    ])


class DynamicModelRoutingPhase3E2ETests(TestCase):
    def setUp(self):
        self.full_role = _make_role(
            'مدير الإنتاج والتشغيل',
            {
                'design_view': True,
                'design_edit': True,
                'cutting_view': True,
                'cutting_edit': True,
                'qc_view': True,
                'qc_edit': True,
                'printing_view': True,
                'printing_edit': True,
                'sewing_view': True,
                'sewing_edit': True,
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
                'dozens_packing': True,
                'dozens_packing_view': True,
                'dozens_packing_edit': True,
                'model_stage_rollback': True,
                'can_add_cutting_notes': True,
                'can_add_qc_before_print_notes': True,
                'can_add_qc_after_print_notes': True,
                'can_add_printing_notes': True,
                'can_add_sewing_notes': True,
            },
            rank_level=2,
        )
        self.operator = _make_user('ops_p3', 'أحمد التشغيل', role=self.full_role, rank_level=2)
        self.sudo_user = _make_user('sudo_p3', 'مدير النظام الأعلى', is_sudo=True, rank_level=0)

        self.client = _client_for(self.operator)
        self.sudo_client = _client_for(self.sudo_user)
        self.future_date = (date.today() + timedelta(days=5)).isoformat()

    def _create_tshirt_group_model(self, code='RT-P3-850'):
        model = ModelItem.objects.create(
            model_code=code,
            model_type='أولادي',
            status='في القص',
            target_cut_quantity=100,
            garment_composition='single_piece',
            accessories_ready_for_sewing=True,
            garment_parts=['shirt'],
        )
        save_model_routing(
            model,
            {
                'groups': [
                    {'temp_id': 'g_tshirt', 'name': 'تيشرت', 'garment_type': 'shirt', 'sort_order': 0},
                ],
                'pieces': [
                    {
                        'name': 'صدر',
                        'group_id': 'g_tshirt',
                        'sort_order': 0,
                        'canvas_layout': _chest_two_print_cycles_full_canvas(),
                    },
                    {
                        'name': 'كم',
                        'group_id': 'g_tshirt',
                        'sort_order': 1,
                        'canvas_layout': _sleeve_no_print_full_canvas(),
                    },
                ],
            },
        )
        model.refresh_from_db()
        grp = ModelRoutingGroup.objects.get(model_item=model, name='تيشرت')
        chest = ModelRoutingPiece.objects.get(model_item=model, name='صدر')
        sleeve = ModelRoutingPiece.objects.get(model_item=model, name='كم')
        return model, grp, chest, sleeve

    def _run_to_sewing_convergence_split(self, model, grp, chest, sleeve):
        """
        ينفّذ القص ثم يوصّل «كم» إلى sewing (98 سليم) بينما يبقي «صدر» في الطباعة (دورة 2).
        """
        # 1) القص مرة واحدة للمجموعة تيشرت (100 قطعة)
        cut_resp = self.client.post(
            '/api/cutting-records/',
            {
                'model_id': model.client_id,
                'routing_group_id': grp.pk,
                'spread_number': 1,
                'cutter_name': 'عم سعيد',
                'layers_count': 10,
                'pieces_per_layer': 10,
                'pieces_count': 100,
                'color_layers': [
                    {'color_name': 'أبيض', 'layers_count': 10, 'layer_weight': 12.0, 'pieces_count': 100}
                ],
            },
            format='json',
        )
        self.assertEqual(cut_resp.status_code, status.HTTP_201_CREATED, cut_resp.data)

        fin_cut = self.client.post(
            f'/api/models/{model.client_id}/finish_cutting/',
            {'routing_group_id': grp.pk},
            format='json',
        )
        self.assertEqual(fin_cut.status_code, status.HTTP_200_OK, fin_cut.data)

        # 2) كم يكمل عد قبل الطباعة (98 سليم، 2 تالف) -> يصل مباشرة إلى sewing (خطوة 4)
        qc_sleeve = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'before_print',
                'routing_piece_id': sleeve.pk,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': 'M', 'good_qty': 98, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(qc_sleeve.status_code, status.HTTP_200_OK, qc_sleeve.data)
        sleeve.refresh_from_db()
        self.assertEqual(sleeve.current_step_index, 4)  # sewing

        # 3) صدر يكمل عد قبل الطباعة (96 سليم) -> طباعة دورة 1 -> عد بعد الطباعة دورة 1 (94 سليم) -> طباعة دورة 2
        qc_chest_bp = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'before_print',
                'routing_piece_id': chest.pk,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': 'M', 'good_qty': 96, 'defect_qty': 4}
                ],
            },
            format='json',
        )
        self.assertEqual(qc_chest_bp.status_code, status.HTTP_200_OK, qc_chest_bp.data)

        # طباعة دورة 1
        p1 = self.client.post(
            '/api/dispatches/',
            {
                'model_id': model.client_id,
                'routing_piece_id': chest.pk,
                'shop_name': 'مطبعة النيل',
                'pieces_count': 96,
                'print_type': 'سلك سكرين',
                'expected_delivery_date': self.future_date,
            },
            format='json',
        )
        self.assertEqual(p1.status_code, status.HTTP_201_CREATED, p1.data)
        p1_rec = self.client.post(
            f"/api/dispatches/{p1.data['id']}/receive/",
            {'received_qty': 96},
            format='json',
        )
        self.assertEqual(p1_rec.status_code, status.HTTP_200_OK, p1_rec.data)

        # عد بعد الطباعة دورة 1 (94 سليم) -> ينقل صدر تلقائياً إلى الطباعة دورة 2 (خطوة 6)
        qc_chest_ap1 = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_print',
                'routing_piece_id': chest.pk,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': 'M', 'good_qty': 94, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(qc_chest_ap1.status_code, status.HTTP_200_OK, qc_chest_ap1.data)
        chest.refresh_from_db()
        self.assertEqual(chest.current_step_index, 6)  # printing cycle 2

    def test_e2e_sewing_group_convergence_and_post_sewing_to_dozens(self):
        """
        اختبار End-to-End كامل لموديل custom بمجموعة «تيشرت» (صدر بدورتين طباعة + كم بدون طباعة):
        1. لا يظهر تيشرت جاهزاً للمكن طالما كم وصل sewing بينما صدر ما زال في الطباعة دورة 2،
           بل يظهر ضمن waiting_groups، ويُرفض إرساله أو إرسال كم منفرداً للمكن.
        2. فور انتهاء صدر من دورة 2 والفرز بعدها (92 سليم) -> يظهر تيشرت ككارت مجموعة واحدة فقط
           بكمية min(92, 98) = 92.
        3. إرسال واستلام تيشرت من المكن -> يتقدم كل من صدر وكم معاً إلى qc_after_sewing ثم finishing
           ثم ironing ثم packaging ثم dozens (مع سحب العدد الفعلي من العد بعد المكن بدقة).
        """
        model, grp, chest, sleeve = self._create_tshirt_group_model(code='RT-P3-E2E')
        self._run_to_sewing_convergence_split(model, grp, chest, sleeve)

        # --- التحقق 1: عدم الجاهزية للمكن + ظهور في waiting_groups ---
        sew_units = get_sewing_ready_units(model)
        self.assertEqual(sew_units['ready_units'], [])
        self.assertEqual(len(sew_units['waiting_groups']), 1)
        wg = sew_units['waiting_groups'][0]
        self.assertEqual(wg['routing_group_id'], grp.pk)
        self.assertEqual(wg['name'], 'تيشرت')
        self.assertEqual([p['name'] for p in wg['ready_pieces']], ['كم'])
        self.assertEqual([p['name'] for p in wg['pending_pieces']], ['صدر'])
        self.assertEqual(wg['pending_pieces'][0]['current_stage_key'], 'printing')
        self.assertEqual(wg['pending_pieces'][0]['current_cycle_number'], 2)

        # رفض إرسال المجموعة قبل تجمع كل أجزائها
        bad_grp_disp = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 90,
                'expected_delivery_date': self.future_date,
                'routing_group_id': grp.pk,
                'piece_label': 'تيشرت',
            },
            format='json',
        )
        self.assertEqual(bad_grp_disp.status_code, status.HTTP_400_BAD_REQUEST)

        # رفض إرسال قطعة فرعية («كم») منفردة للمكن وهي تابعة لمجموعة
        bad_subpiece_disp = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 90,
                'expected_delivery_date': self.future_date,
                'routing_piece_id': sleeve.pk,
                'piece_label': 'كم',
            },
            format='json',
        )
        self.assertEqual(bad_subpiece_disp.status_code, status.HTTP_400_BAD_REQUEST)

        # --- إتمام صدر لدورة 2 (طباعة + عد بعد الطباعة 92 سليم) ---
        p2 = self.client.post(
            '/api/dispatches/',
            {
                'model_id': model.client_id,
                'routing_piece_id': chest.pk,
                'shop_name': 'ورشة تطريز الشروق',
                'pieces_count': 94,
                'print_type': 'تطريز كمبيوتر',
                'expected_delivery_date': self.future_date,
            },
            format='json',
        )
        self.assertEqual(p2.status_code, status.HTTP_201_CREATED, p2.data)
        self.assertEqual(p2.data['cycle_number'], 2)
        p2_rec = self.client.post(
            f"/api/dispatches/{p2.data['id']}/receive/",
            {'received_qty': 94},
            format='json',
        )
        self.assertEqual(p2_rec.status_code, status.HTTP_200_OK, p2_rec.data)

        qc_chest_ap2 = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_print',
                'routing_piece_id': chest.pk,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': 'M', 'good_qty': 92, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(qc_chest_ap2.status_code, status.HTTP_200_OK, qc_chest_ap2.data)

        # --- التحقق 2: تيشرت يظهر ككارت مجموعة واحدة فقط بكمية min(92, 98) = 92 ---
        model_detail = self.client.get(f'/api/models/{model.client_id}/')
        self.assertEqual(model_detail.status_code, status.HTTP_200_OK)
        sew_payload = model_detail.data['routing_sewing_units']
        self.assertEqual(sew_payload['waiting_groups'], [])
        self.assertEqual(len(sew_payload['ready_units']), 1)
        ready_card = sew_payload['ready_units'][0]
        self.assertEqual(ready_card['unit_type'], 'group')
        self.assertEqual(ready_card['routing_group_id'], grp.pk)
        self.assertEqual(ready_card['name'], 'تيشرت')
        self.assertEqual(ready_card['piece_names'], ['صدر', 'كم'])
        self.assertEqual(ready_card['available_quantity'], 92)
        self.assertEqual(ready_card['remaining_quantity'], 92)

        tracker = model_detail.data['routing_live_tracker']
        self.assertEqual(tracker['total_pieces'], 2)
        self.assertTrue(tracker['groups'][0]['is_converged_for_sewing'])

        # --- التحقق 3: إرسال واستلام تيشرت من المكن (مع فحص تجاوز الحد) ---
        over_limit_blocked = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 95,
                'expected_delivery_date': self.future_date,
                'routing_group_id': grp.pk,
                'piece_type': 'تيشرت',
                'piece_label': 'تيشرت',
            },
            format='json',
        )
        self.assertEqual(over_limit_blocked.status_code, status.HTTP_400_BAD_REQUEST)

        sew_disp_resp = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 92,
                'expected_delivery_date': self.future_date,
                'routing_group_id': grp.pk,
                'piece_type': 'تيشرت',
                'piece_label': 'تيشرت',
            },
            format='json',
        )
        self.assertEqual(sew_disp_resp.status_code, status.HTTP_200_OK, sew_disp_resp.data)
        self.assertEqual(sew_disp_resp.data['routing_group_id'], grp.pk)
        self.assertIsNone(sew_disp_resp.data['routing_piece_id'])
        self.assertEqual(sew_disp_resp.data['routing_group_name'], 'تيشرت')
        self.assertEqual(sew_disp_resp.data['piece_type'], 'تيشرت')

        # أثناء وجودها بالورشة لا تظهر ضمن ready_units بل في in_sewing_units
        mid_units = get_sewing_ready_units(model)
        self.assertEqual(mid_units['ready_units'], [])
        self.assertEqual(len(mid_units['in_sewing_units']), 1)

        # استلام تشغيلة المكن -> يتقدم كل من صدر وكم معاً إلى qc_after_sewing
        sew_rec_resp = self.client.post(
            f"/api/sewing-dispatches/{sew_disp_resp.data['id']}/receive/",
            {'received_qty': 92},
            format='json',
        )
        self.assertEqual(sew_rec_resp.status_code, status.HTTP_200_OK, sew_rec_resp.data)

        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 9)   # qc_after_sewing
        self.assertEqual(sleeve.current_step_index, 5)  # qc_after_sewing

        # --- التحقق 4: العد بعد المكن على مستوى المجموعة تيشرت -> يتقدم الاثنان إلى finishing ---
        qc_after_sew = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_sewing',
                'routing_group_id': grp.pk,
                'advance_stage': True,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': 'M', 'good_qty': 90, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(qc_after_sew.status_code, status.HTTP_200_OK, qc_after_sew.data)
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 10)  # finishing
        self.assertEqual(sleeve.current_step_index, 6)  # finishing

        # --- التشطيب (finishing) ---
        start_fin = self.client.post(
            f'/api/models/{model.client_id}/start_finishing/',
            {'parts': ['shirt'], 'vendor_name': 'ورشة تشطيب النور'},
            format='json',
        )
        self.assertEqual(start_fin.status_code, status.HTTP_201_CREATED, start_fin.data)
        fin_rec_id = start_fin.data['finishingRecords'][0]['id']

        rec_fin = self.client.post(
            f'/api/models/{model.client_id}/receive_finishing/',
            {'record_id': fin_rec_id},
            format='json',
        )
        self.assertEqual(rec_fin.status_code, status.HTTP_200_OK, rec_fin.data)
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 11)  # ironing
        self.assertEqual(sleeve.current_step_index, 7)  # ironing

        # --- المكواة (ironing) ---
        start_iron = self.client.post(
            f'/api/models/{model.client_id}/start_ironing/',
            {'part_type': 'shirt', 'vendor_name': 'مكواة النور'},
            format='json',
        )
        self.assertEqual(start_iron.status_code, status.HTTP_201_CREATED, start_iron.data)
        iron_rec_id = start_iron.data['assemblyStageRecords'][0]['id']

        rec_iron = self.client.post(
            f'/api/models/{model.client_id}/receive_ironing/',
            {'record_id': iron_rec_id},
            format='json',
        )
        self.assertEqual(rec_iron.status_code, status.HTTP_200_OK, rec_iron.data)
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 12)  # packaging
        self.assertEqual(sleeve.current_step_index, 8)  # packaging

        # --- التعبئة والتغليف (packaging) ---
        start_pack = self.client.post(
            f'/api/models/{model.client_id}/start_assembly_stage/',
            {'stage': 'packaging', 'vendor_name': 'تغليف المصنع'},
            format='json',
        )
        self.assertEqual(start_pack.status_code, status.HTTP_201_CREATED, start_pack.data)
        pack_rec_id = start_pack.data['assemblyStageRecord']['id']

        rec_pack = self.client.post(
            f'/api/models/{model.client_id}/receive_assembly_stage/',
            {'record_id': pack_rec_id},
            format='json',
        )
        self.assertEqual(rec_pack.status_code, status.HTTP_200_OK, rec_pack.data)
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 13)  # dozens
        self.assertEqual(sleeve.current_step_index, 9)  # dozens

        # --- الدست (dozens): سحب العدد الفعلي من العد بعد المكن (90) بدقة ---
        doz_list = self.client.get('/api/dozens/')
        self.assertEqual(doz_list.status_code, status.HTTP_200_OK)
        ready_doz = [item for item in doz_list.data['ready'] if item['model_id'] == model.client_id]
        self.assertEqual(len(ready_doz), 1)
        self.assertEqual(ready_doz[0]['actual_pieces'], 90)

        doz_start = self.client.post(
            '/api/dozens/start/',
            {'model_id': model.client_id},
            format='json',
        )
        self.assertEqual(doz_start.status_code, status.HTTP_201_CREATED, doz_start.data)
        self.assertEqual(doz_start.data['actual_pieces'], 90)

        doz_batch = self.client.post(
            f"/api/dozens/{doz_start.data['id']}/record-batch/",
            {'dozens_count': 7, 'extra_pieces': 6, 'notes': 'إغلاق كامل'},
            format='json',
        )
        self.assertEqual(doz_batch.status_code, status.HTTP_201_CREATED, doz_batch.data)

        model.refresh_from_db()
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(model.status, 'مخزن الإنتاج التام')
        self.assertEqual(chest.current_step_index, 14)   # completed (13 + 1)
        self.assertEqual(sleeve.current_step_index, 10)  # completed (9 + 1)

        final_detail = self.client.get(f'/api/models/{model.client_id}/')
        self.assertEqual(final_detail.data['routing_live_tracker']['completed_pieces'], 2)
        self.assertEqual(final_detail.data['routing_live_tracker']['overall_progress_pct'], 100)

    def test_custom_model_rollback_preserves_routing_and_resets_step_indices(self):
        """
        اختبار التراجع (rollback-stage) على موديل custom:
        - الاحتفاظ بتعريفات ModelRoutingGroup / ModelRoutingPiece / ModelRoutingStep دون حذفها.
        - إعادة ضبط current_step_index لكل قطعة إلى أول خطوة مطابقة لـ target_stage (أو أقرب خطوة سابقة).
        - حفظ قيم current_step_index السابقة في deleted_records_snapshot بـ ModelStageRollbackLog و AuditLog
          مع توافق Sudo التام.
        """
        model, grp, chest, sleeve = self._create_tshirt_group_model(code='RT-P3-RBLK')
        self._run_to_sewing_convergence_split(model, grp, chest, sleeve)

        # أكمل دورة 2 لصدر ووصّل المجموعة إلى qc_after_sewing
        p2 = self.client.post(
            '/api/dispatches/',
            {
                'model_id': model.client_id,
                'routing_piece_id': chest.pk,
                'shop_name': 'ورشة تطريز',
                'pieces_count': 94,
                'print_type': 'تطريز',
                'expected_delivery_date': self.future_date,
            },
            format='json',
        )
        self.client.post(f"/api/dispatches/{p2.data['id']}/receive/", {'received_qty': 94}, format='json')
        self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_print',
                'routing_piece_id': chest.pk,
                'advance_stage': True,
                'matrix_entries': [{'color_name': 'أبيض', 'size': 'M', 'good_qty': 92, 'defect_qty': 2}],
            },
            format='json',
        )
        sew_disp = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة المكن',
                'pieces_count': 92,
                'expected_delivery_date': self.future_date,
                'routing_group_id': grp.pk,
                'piece_type': 'تيشرت',
                'piece_label': 'تيشرت',
            },
            format='json',
        )
        self.client.post(f"/api/sewing-dispatches/{sew_disp.data['id']}/receive/", {'received_qty': 92}, format='json')

        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 9)   # qc_after_sewing
        self.assertEqual(sleeve.current_step_index, 5)  # qc_after_sewing

        orig_groups_cnt = ModelRoutingGroup.objects.filter(model_item=model).count()
        orig_pieces_cnt = ModelRoutingPiece.objects.filter(model_item=model).count()
        orig_steps_cnt = ModelRoutingStep.objects.filter(piece__model_item=model).count()

        # معاينة التراجع قبل التنفيذ
        preview_resp = self.sudo_client.get(f'/api/models/{model.client_id}/rollback-preview/')
        self.assertEqual(preview_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(preview_resp.data['routing_mode'], 'custom')
        self.assertEqual(preview_resp.data['current_stage'], 'qc_after_sewing')
        self.assertEqual(len(preview_resp.data['routing_pieces']), 2)

        # تنفيذ التراجع إلى مرحلة printing عبر حساب Sudo
        rb_resp = self.sudo_client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'target_stage': 'printing',
                'reason': 'إعادة ضبط الطباعة وتعديل التصميم على الصدر قبل المكن',
            },
            format='json',
        )
        self.assertEqual(rb_resp.status_code, status.HTTP_200_OK, rb_resp.data)

        # 1) بقاء تعريفات خط السير سليمة 100%
        self.assertEqual(ModelRoutingGroup.objects.filter(model_item=model).count(), orig_groups_cnt)
        self.assertEqual(ModelRoutingPiece.objects.filter(model_item=model).count(), orig_pieces_cnt)
        self.assertEqual(ModelRoutingStep.objects.filter(piece__model_item=model).count(), orig_steps_cnt)

        # 2) إعادة ضبط current_step_index بدقة:
        #    - صدر يحتوي printing (دورة 1 في خطوة 4، دورة 2 في خطوة 6) -> يرجع لأول خطوة مطابقة (4)
        #    - كم لا يحتوي printing -> يرجع لأقرب خطوة سابقة لها في مساره (qc_before_print = خطوة 3)
        chest.refresh_from_db()
        sleeve.refresh_from_db()
        self.assertEqual(chest.current_step_index, 4)
        self.assertEqual(sleeve.current_step_index, 3)

        # 3) مسح سجلات المكن والطباعة اللاحقة فقط مع بقاء القص وعد قبل الطباعة
        self.assertEqual(SewingDispatch.objects.filter(model=model).count(), 0)
        self.assertEqual(PrintDispatch.objects.filter(model=model).count(), 0)
        self.assertGreater(CuttingRecord.objects.filter(model=model).count(), 0)
        self.assertGreater(QCRecord.objects.filter(model=model, stage='before_print').count(), 0)

        # 4) حفظ القيم السابقة في ModelStageRollbackLog و AuditLog (حتى لـ Sudo)
        rb_log = ModelStageRollbackLog.objects.filter(model_item=model).first()
        self.assertIsNotNone(rb_log)
        snap = rb_log.deleted_records_snapshot
        before_map = {item['piece_name']: item['previous_step_index'] for item in snap['routing_pieces_before']}
        self.assertEqual(before_map, {'صدر': 9, 'كم': 5})
        rb_map = {
            item['piece_name']: (item['previous_step_index'], item['new_step_index'])
            for item in snap['routing_pieces_rollback']
        }
        self.assertEqual(rb_map, {'صدر': (9, 4), 'كم': (5, 3)})

        audit = AuditLog.objects.filter(
            action_type='model_stage_rollback',
            target_name=model.model_code,
        ).first()
        self.assertIsNotNone(audit)
        self.assertIn('صدر', audit.details)
        self.assertTrue(any('routing_piece_' in (ch.get('field') or '') for ch in (audit.changes or [])))

    def test_custom_standalone_piece_and_over_limit_and_custom_names(self):
        """
        يتحقق من:
        - دعم القطع المنفردة (بدون مجموعة) مثل «برمودا» أو «بودي» في قسم المكن.
        - قبول أسماء المجموعات والقطع المخصصة في SewingDispatch.piece_type و piece_label.
        - دعم allow_over_limit: true بتأكيد إضافي للموديلات الـ custom.
        """
        model = ModelItem.objects.create(
            model_code='RT-P3-STAND',
            model_type='بناتي',
            status='في القص',
            target_cut_quantity=60,
            garment_composition='single_piece',
            accessories_ready_for_sewing=True,
            garment_parts=['pants'],
        )
        save_model_routing(
            model,
            {
                'groups': [],
                'pieces': [
                    {
                        'name': 'برمودا',
                        'group_id': None,
                        'sort_order': 0,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing', 'qc_after_sewing', 'dozens']),
                    },
                    {
                        'name': 'بودي',
                        'group_id': None,
                        'sort_order': 1,
                        'canvas_layout': _linear_canvas(['design', 'cutting', 'sewing', 'qc_after_sewing', 'dozens']),
                    },
                ],
            },
        )
        bermuda = ModelRoutingPiece.objects.get(model_item=model, name='برمودا')
        bodysuit = ModelRoutingPiece.objects.get(model_item=model, name='بودي')

        # قص للقطعتين المنفردتين
        for pc in (bermuda, bodysuit):
            r = self.client.post(
                '/api/cutting-records/',
                {
                    'model_id': model.client_id,
                    'routing_piece_id': pc.pk,
                    'spread_number': 1,
                    'layers_count': 6,
                    'pieces_per_layer': 10,
                    'pieces_count': 60,
                },
                format='json',
            )
            self.assertEqual(r.status_code, status.HTTP_201_CREATED)

        self.client.post(f'/api/models/{model.client_id}/finish_cutting/', {}, format='json')

        units = get_sewing_ready_units(model)
        self.assertEqual(len(units['ready_units']), 2)
        self.assertEqual({u['name'] for u in units['ready_units']}, {'برمودا', 'بودي'})

        # إرسال «برمودا» مع allow_over_limit: true (65 > 60)
        disp_resp = self.client.post(
            f'/api/models/{model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الفتح',
                'pieces_count': 65,
                'expected_delivery_date': self.future_date,
                'routing_piece_id': bermuda.pk,
                'piece_type': 'برمودا',
                'piece_label': 'برمودا',
                'allow_over_limit': True,
            },
            format='json',
        )
        self.assertEqual(disp_resp.status_code, status.HTTP_200_OK, disp_resp.data)
        self.assertEqual(disp_resp.data['piece_type'], 'برمودا')
        self.assertEqual(disp_resp.data['routing_piece_id'], bermuda.pk)
        self.assertIsNone(disp_resp.data['routing_group_id'])

        # استلام «برمودا» يقدمها وحدها بدون التأثير على «بودي»
        rec_resp = self.client.post(
            f"/api/sewing-dispatches/{disp_resp.data['id']}/receive/",
            {'received_qty': 65},
            format='json',
        )
        self.assertEqual(rec_resp.status_code, status.HTTP_200_OK)
        bermuda.refresh_from_db()
        bodysuit.refresh_from_db()
        self.assertEqual(bermuda.current_step_index, 4)   # qc_after_sewing
        self.assertEqual(bodysuit.current_step_index, 3)  # ما زالت في sewing

    def test_legacy_model_unaffected_and_state_endpoint_no_n_plus_1(self):
        """
        التحقق من:
        1. عدم تأثر الموديلات التقليدية (routing_mode == 'legacy') نهائياً.
        2. كفاءة /api/state/ بدون N+1 queries مع تضمين routing_sewing_units و routing_live_tracker.
        """
        legacy_model = ModelItem.objects.create(
            model_code='LEG-P3-001',
            model_type='أولادي',
            status='في قسم المكن',
            target_cut_quantity=80,
            total_cut_pieces=80,
            accessories_ready_for_sewing=True,
            cut_shirt_pieces=80,
            cut_pants_pieces=80,
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'sewing', 'pants': 'sewing'},
        )
        CuttingRecord.objects.create(
            model=legacy_model,
            part_type='shirt',
            spread_number=1,
            layers_count=8,
            pieces_per_layer=10,
            pieces_count=80,
        )

        # إرسال واستلام عادي للموديل التقليدي
        leg_disp = self.client.post(
            f'/api/models/{legacy_model.client_id}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة كلاسيك',
                'pieces_count': 80,
                'expected_delivery_date': self.future_date,
                'piece_type': 'shirt',
                'piece_label': 'تيشرت',
            },
            format='json',
        )
        self.assertEqual(leg_disp.status_code, status.HTTP_200_OK, leg_disp.data)
        self.assertIsNone(leg_disp.data['routing_group_id'])
        self.assertIsNone(leg_disp.data['routing_piece_id'])

        leg_rec = self.client.post(
            f"/api/sewing-dispatches/{leg_disp.data['id']}/receive/",
            {'received_qty': 80},
            format='json',
        )
        self.assertEqual(leg_rec.status_code, status.HTTP_200_OK)
        legacy_model.refresh_from_db()
        self.assertEqual(legacy_model.part_stages.get('shirt'), 'qc_after_sewing')

        # إنشاء عدة موديلات custom والتحقق من ثبات عدد استعلامات /api/state/ (بدون N+1)
        self._create_tshirt_group_model(code='RT-P3-S1')
        with CaptureQueriesContext(connection) as ctx_small:
            resp1 = self.client.get('/api/state/')
        self.assertEqual(resp1.status_code, status.HTTP_200_OK)

        # إضافة 4 موديلات custom إضافية -> عدد الاستعلامات يجب ألا ينمو خطياً مع عدد الموديلات
        for idx in range(2, 6):
            self._create_tshirt_group_model(code=f'RT-P3-S{idx}')

        with CaptureQueriesContext(connection) as ctx_large:
            resp2 = self.client.get('/api/state/')
        self.assertEqual(resp2.status_code, status.HTTP_200_OK)

        # يجب ألا يزيد عدد الاستعلامات بشكل ملموس عند إضافة 4 موديلات custom (0 استعلام إضافي لكل موديل)
        self.assertLessEqual(
            len(ctx_large.captured_queries) - len(ctx_small.captured_queries),
            4,
            f'N+1 detected: small={len(ctx_small.captured_queries)}, large={len(ctx_large.captured_queries)}',
        )

        models_by_code = {m['model_code']: m for m in resp2.data['models']}
        self.assertIn('routing_sewing_units', models_by_code['RT-P3-S1'])
        self.assertIn('routing_live_tracker', models_by_code['RT-P3-S1'])
        self.assertEqual(models_by_code['RT-P3-S1']['routing_live_tracker']['total_pieces'], 2)
        self.assertEqual(models_by_code['LEG-P3-001']['routing_mode'], 'legacy')
        self.assertEqual(models_by_code['LEG-P3-001']['routing_sewing_units']['ready_units'], [])
