import uuid

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AuditLog,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    Role,
    UserProfile,
)
from .services_routing import RoutingValidationError, compile_piece_routing_graph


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


def _build_loop_chest_canvas(loop_count=1):
    """التصميم -> القص -> عد قبل الطباعة -> الطباعة -> عد بعد الطباعة -> المكن (مع سهم رجوع للطباعة)."""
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


def _build_simple_linear_canvas(stage_keys):
    nodes = [
        {'id': f'n{i + 1}', 'stage_key': sk, 'x': 80 + i * 200, 'y': 140}
        for i, sk in enumerate(stage_keys)
    ]
    edges = [
        {'id': f'e{i + 1}', 'from': f'n{i + 1}', 'to': f'n{i + 2}', 'is_loop': False, 'loop_count': 0}
        for i in range(len(stage_keys) - 1)
    ]
    return {'nodes': nodes, 'edges': edges}


class DynamicModelRoutingPhase1Tests(TestCase):
    def setUp(self):
        self.design_role = _make_role(
            'مصمم رئيسي',
            {'design_view': True, 'design_edit': True},
            rank_level=2,
        )
        self.cutting_only_role = _make_role(
            'مشرف قص',
            {'cutting_view': True, 'cutting_edit': True},
            rank_level=3,
        )
        self.designer = _make_user('designer_rt', 'أحمد المصمم', role=self.design_role, rank_level=2)
        self.cutter = _make_user('cutter_rt', 'محمود القص', role=self.cutting_only_role, rank_level=3)
        self.sudo_user = _make_user('sudo', 'مدير النظام الأعلى', is_sudo=True, rank_level=0)

        self.design_client = _client_for(self.designer)
        self.cutter_client = _client_for(self.cutter)
        self.sudo_client = _client_for(self.sudo_user)

    def test_compile_graph_unrolls_loop_arrow_exactly(self):
        steps = compile_piece_routing_graph(_build_loop_chest_canvas(loop_count=1))
        expected = [
            (1, 'design', 1),
            (2, 'cutting', 1),
            (3, 'qc_before_print', 1),
            (4, 'printing', 1),
            (5, 'qc_after_print', 1),
            (6, 'printing', 2),
            (7, 'qc_after_print', 2),
            (8, 'sewing', 1),
        ]
        actual = [(s['step_index'], s['stage_key'], s['cycle_number']) for s in steps]
        self.assertEqual(actual, expected)
        self.assertIn('دورة 1', steps[3]['label'])
        self.assertIn('دورة 2', steps[5]['label'])

    def test_create_model_with_routing_payload_and_groups(self):
        routing_payload = {
            'groups': [
                {'temp_id': 'grp-shirt', 'name': 'تيشرت', 'garment_type': 'tshirt', 'sort_order': 0},
                {'temp_id': 'grp-pants', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 1},
            ],
            'pieces': [
                {
                    'name': 'صدر',
                    'group_id': 'grp-shirt',
                    'sort_order': 0,
                    'canvas_layout': _build_loop_chest_canvas(loop_count=1),
                },
                {
                    'name': 'كم',
                    'group_id': 'grp-shirt',
                    'sort_order': 1,
                    'canvas_layout': _build_simple_linear_canvas(
                        ['design', 'cutting', 'qc_before_print', 'printing', 'qc_after_print', 'sewing']
                    ),
                },
                {
                    'name': 'بنطلون',
                    'group_id': 'grp-pants',
                    'sort_order': 2,
                    'canvas_layout': _build_simple_linear_canvas(
                        ['design', 'cutting', 'sewing', 'finishing', 'ironing', 'packaging', 'dozens']
                    ),
                },
            ],
        }

        res = self.design_client.post(
            '/api/models/',
            {
                'model_code': 'RT-2026-A',
                'model_type': 'أولادي',
                'target_cut_quantity': 300,
                'routing_payload': routing_payload,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(res.data['routing_mode'], 'custom')
        self.assertEqual(len(res.data['routing_groups']), 2)
        self.assertEqual([g['name'] for g in res.data['routing_groups']], ['تيشرت', 'بنطلون'])
        self.assertEqual(len(res.data['routing_pieces_summary']), 3)
        chest_summary = res.data['routing_pieces_summary'][0]
        self.assertEqual(chest_summary['name'], 'صدر')
        self.assertEqual(chest_summary['group_name'], 'تيشرت')
        self.assertEqual(chest_summary['steps_count'], 8)

        # GET /api/models/<id>/routing/ returns full canvas_layout and compiled steps
        model_id = res.data['id']
        get_res = self.design_client.get(f'/api/models/{model_id}/routing/')
        self.assertEqual(get_res.status_code, status.HTTP_200_OK)
        self.assertEqual(get_res.data['routing_mode'], 'custom')
        self.assertEqual(len(get_res.data['groups']), 2)
        self.assertEqual(len(get_res.data['pieces']), 3)
        chest_piece = get_res.data['pieces'][0]
        self.assertEqual(
            [(st['step_index'], st['stage_key'], st['cycle_number']) for st in chest_piece['steps']],
            [
                (1, 'design', 1),
                (2, 'cutting', 1),
                (3, 'qc_before_print', 1),
                (4, 'printing', 1),
                (5, 'qc_after_print', 1),
                (6, 'printing', 2),
                (7, 'qc_after_print', 2),
                (8, 'sewing', 1),
            ],
        )

        # StateViewSet exposes lightweight routing summary
        state_res = self.design_client.get('/api/state/')
        self.assertEqual(state_res.status_code, status.HTTP_200_OK)
        state_model = next(m for m in state_res.data['models'] if m['model_code'] == 'RT-2026-A')
        self.assertEqual(state_model['routing_mode'], 'custom')
        self.assertEqual(len(state_model['routing_groups']), 2)
        self.assertEqual(len(state_model['routing_pieces_summary']), 3)

    def test_put_routing_updates_db_and_logs_audit_with_server_section(self):
        legacy_model = ModelItem.objects.create(
            model_code='RT-LEGACY-1',
            model_type='أولادي',
            target_cut_quantity=250,
        )
        self.assertEqual(legacy_model.routing_mode, 'legacy')

        # Another legacy model that will NOT be touched
        untouched_legacy = ModelItem.objects.create(
            model_code='RT-LEGACY-KEEP',
            model_type='بناتي',
            target_cut_quantity=150,
        )

        payload = {
            'groups': [
                {'temp_id': 'g1', 'name': 'تيشرت', 'garment_type': 'tshirt', 'sort_order': 0},
                {'temp_id': 'g2', 'name': 'بنطلون', 'garment_type': 'pants', 'sort_order': 1},
            ],
            'pieces': [
                {
                    'name': 'صدر',
                    'group_id': 'g1',
                    'sort_order': 0,
                    'canvas_layout': _build_loop_chest_canvas(loop_count=1),
                },
                {
                    'name': 'كم',
                    'group_id': 'g1',
                    'sort_order': 1,
                    'canvas_layout': _build_simple_linear_canvas(['design', 'cutting', 'printing', 'sewing']),
                },
                {
                    'name': 'بنطلون',
                    'group_id': 'g2',
                    'sort_order': 2,
                    'canvas_layout': _build_simple_linear_canvas(['design', 'cutting', 'sewing']),
                },
            ],
        }

        # محاولة تزوير X-Audit-Section يجب أن تُتجاهل ويُسجّل القسم سيرفرياً كـ 'التصميم'
        res = self.design_client.put(
            f'/api/models/{legacy_model.client_id}/routing/',
            payload,
            format='json',
            HTTP_X_AUDIT_SECTION='المخازن',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)

        legacy_model.refresh_from_db()
        untouched_legacy.refresh_from_db()
        self.assertEqual(legacy_model.routing_mode, 'custom')
        self.assertEqual(untouched_legacy.routing_mode, 'legacy')

        # التحقق من قاعدة البيانات مباشرةً
        self.assertEqual(ModelRoutingGroup.objects.filter(model_item=legacy_model).count(), 2)
        self.assertEqual(ModelRoutingPiece.objects.filter(model_item=legacy_model).count(), 3)
        chest = ModelRoutingPiece.objects.get(model_item=legacy_model, name='صدر')
        self.assertEqual(chest.group.name, 'تيشرت')
        chest_steps = list(
            ModelRoutingStep.objects.filter(piece=chest)
            .order_by('step_index')
            .values_list('step_index', 'stage_key', 'cycle_number')
        )
        self.assertEqual(
            chest_steps,
            [
                (1, 'design', 1),
                (2, 'cutting', 1),
                (3, 'qc_before_print', 1),
                (4, 'printing', 1),
                (5, 'qc_after_print', 1),
                (6, 'printing', 2),
                (7, 'qc_after_print', 2),
                (8, 'sewing', 1),
            ],
        )

        # التحقق من تسجيل العملية في AuditLog بقسم 'التصميم' حصراً
        audit_entry = AuditLog.objects.filter(target_name='RT-LEGACY-1').order_by('-id').first()
        self.assertIsNotNone(audit_entry)
        self.assertEqual(audit_entry.section, 'التصميم')
        self.assertIn('خط سير الموديل', audit_entry.details)

        # التحقق من بقاء الموديل التقليدي الآخر بدون أي تغيير في الـ Serializer
        state_res = self.design_client.get('/api/state/')
        kept = next(m for m in state_res.data['models'] if m['model_code'] == 'RT-LEGACY-KEEP')
        self.assertEqual(kept['routing_mode'], 'legacy')
        self.assertEqual(kept['routing_groups'], [])
        self.assertEqual(kept['routing_pieces_summary'], [])

    def test_reject_undefined_infinite_cycle_and_excessive_steps(self):
        model = ModelItem.objects.create(model_code='RT-ERR-1', target_cut_quantity=100)

        # 1) حلقة غير معرّفة بـ is_loop / loop_count
        bad_cycle_layout = {
            'nodes': [
                {'id': 'n1', 'stage_key': 'design', 'x': 50, 'y': 100},
                {'id': 'n2', 'stage_key': 'printing', 'x': 250, 'y': 100},
                {'id': 'n3', 'stage_key': 'qc_after_print', 'x': 450, 'y': 100},
            ],
            'edges': [
                {'id': 'e1', 'from': 'n1', 'to': 'n2', 'is_loop': False},
                {'id': 'e2', 'from': 'n2', 'to': 'n3', 'is_loop': False},
                {'id': 'e3', 'from': 'n3', 'to': 'n2', 'is_loop': False},
            ],
        }
        res = self.design_client.put(
            f'/api/models/{model.pk}/routing/',
            {'groups': [], 'pieces': [{'name': 'صدر', 'canvas_layout': bad_cycle_layout}]},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('detail', res.data)

        # 2) سهم رجوع is_loop=True بدون loop_count صالح
        bad_loop_count_layout = {
            'nodes': [
                {'id': 'n1', 'stage_key': 'printing', 'x': 100, 'y': 100},
                {'id': 'n2', 'stage_key': 'qc_after_print', 'x': 300, 'y': 100},
            ],
            'edges': [
                {'id': 'e1', 'from': 'n1', 'to': 'n2', 'is_loop': False},
                {'id': 'e2', 'from': 'n2', 'to': 'n1', 'is_loop': True, 'loop_count': 0},
            ],
        }
        res2 = self.design_client.put(
            f'/api/models/{model.pk}/routing/',
            {'groups': [], 'pieces': [{'name': 'صدر', 'canvas_layout': bad_loop_count_layout}]},
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_400_BAD_REQUEST)

        # 3) مسار ينتج > 40 خطوة للقطعة (8 مراحل × 6 دورات = 48 > 40)
        long_stages = [
            'design', 'cutting', 'qc_before_print', 'printing',
            'qc_after_print', 'sewing', 'finishing', 'ironing',
        ]
        long_canvas = _build_simple_linear_canvas(long_stages)
        long_canvas['edges'].append(
            {'id': 'e_big_loop', 'from': 'n8', 'to': 'n1', 'is_loop': True, 'loop_count': 5}
        )
        with self.assertRaises(RoutingValidationError):
            compile_piece_routing_graph(long_canvas)

        res3 = self.design_client.put(
            f'/api/models/{model.pk}/routing/',
            {'groups': [], 'pieces': [{'name': 'صدر', 'canvas_layout': long_canvas}]},
            format='json',
        )
        self.assertEqual(res3.status_code, status.HTTP_400_BAD_REQUEST)

        # الموديل يبقى legacy لأن كل المحاولات الفاشلة رُفضت قبل الحفظ
        model.refresh_from_db()
        self.assertEqual(model.routing_mode, 'legacy')

    def test_permissions_and_sudo_compatibility(self):
        model = ModelItem.objects.create(model_code='RT-PERM-1', target_cut_quantity=100)
        valid_payload = {
            'groups': [{'temp_id': 'g1', 'name': 'تيشرت', 'garment_type': 'tshirt', 'sort_order': 0}],
            'pieces': [
                {
                    'name': 'تيشرت كامل',
                    'group_id': 'g1',
                    'sort_order': 0,
                    'canvas_layout': _build_simple_linear_canvas(['design', 'cutting', 'sewing']),
                }
            ],
        }

        # مشرف القص بدون design_edit يقرأ فقط ويُمنع من التعديل (403)
        get_res = self.cutter_client.get(f'/api/models/{model.pk}/routing/')
        self.assertEqual(get_res.status_code, status.HTTP_200_OK)
        self.assertEqual(get_res.data['routing_mode'], 'legacy')

        put_denied = self.cutter_client.put(
            f'/api/models/{model.pk}/routing/',
            valid_payload,
            format='json',
        )
        self.assertEqual(put_denied.status_code, status.HTTP_403_FORBIDDEN)

        # حساب Sudo يملك كامل الصلاحية للحفظ والقراءة دون تسجيله في AuditLog
        before_logs = AuditLog.objects.count()
        sudo_put = self.sudo_client.put(
            f'/api/models/{model.pk}/routing/',
            valid_payload,
            format='json',
        )
        self.assertEqual(sudo_put.status_code, status.HTTP_200_OK, sudo_put.data)
        self.assertEqual(sudo_put.data['routing_mode'], 'custom')
        self.assertEqual(len(sudo_put.data['pieces'][0]['steps']), 3)
        self.assertEqual(AuditLog.objects.count(), before_logs)
