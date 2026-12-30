from datetime import date, timedelta
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AssemblyStageRecord,
    CuttingRecord,
    CuttingSpreadLayer,
    FinishingRecord,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    QCRecord,
    RANK_LEVEL_ONE,
    Role,
    SizeDef,
    UserProfile,
)
from .services_stages import compute_packaging_expected_breakdown


def _make_admin_client(username='pack_var_admin'):
    role, _ = Role.objects.get_or_create(
        name=f'role-{username}',
        defaults={
            'permissions_json': {
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
                'qc_view': True,
                'qc_edit': True,
                'manage_permissions': True,
            },
            'rank_level': RANK_LEVEL_ONE,
        },
    )
    user = UserProfile(
        username=username,
        real_name='مدير التعبئة للاختبار',
        role=role,
        rank_level=RANK_LEVEL_ONE,
        is_active=True,
    )
    user.auth_token = f'tok-{username}'
    user.set_password('pass1234')
    user.save()
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
    return client, user


class PackagingVarianceTests(TestCase):
    def setUp(self):
        self.client, self.user = _make_admin_client()
        self.today = date.today()
        self.size_def = SizeDef.objects.create(name='أطفالي', values='S, M, L')

        # Multi-part model (تيشرت + بنطلون)
        self.model = ModelItem.objects.create(
            model_code='PKG-VAR-01',
            model_type='ولادي',
            status='في التعبئة والتغليف',
            size_category_id=self.size_def.client_id,
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'packaging', 'pants': 'packaging'},
            total_cut_pieces=300,
        )

    def _seed_multipart_qc_and_finishing(self):
        # Black / M:
        #   Shirt QC after_sewing = 108; Finishing scrap = 2, repairs = 7 (must NOT be deducted), shortage[M] = 1 -> Net = 105
        #   Pants QC after_sewing = 104; Finishing scrap = 2 -> Net = 102
        #   Expected: 102 sets + 3 shirt leftover
        QCRecord.objects.create(
            model=self.model, stage='after_sewing', part_type='shirt',
            color_name='أسود', size='M', counted_pieces=108, defect_pieces=0, checked_by='فاحص'
        )
        QCRecord.objects.create(
            model=self.model, stage='after_sewing', part_type='pants',
            color_name='أسود', size='M', counted_pieces=104, defect_pieces=0, checked_by='فاحص'
        )
        # White / L:
        #   Shirt QC after_sewing = 80; Finishing scrap = 0 -> Net = 80
        #   Pants QC after_sewing = 85; Finishing scrap = 1 -> Net = 84
        #   Expected: 80 sets + 4 pants leftover
        QCRecord.objects.create(
            model=self.model, stage='after_sewing', part_type='shirt',
            color_name='أبيض', size='L', counted_pieces=80, defect_pieces=0, checked_by='فاحص'
        )
        QCRecord.objects.create(
            model=self.model, stage='after_sewing', part_type='pants',
            color_name='أبيض', size='L', counted_pieces=85, defect_pieces=0, checked_by='فاحص'
        )

        # Older before_print QC should be ignored since after_sewing exists
        QCRecord.objects.create(
            model=self.model, stage='before_print', part_type='shirt',
            color_name='أسود', size='M', counted_pieces=200, defect_pieces=0, checked_by='فاحص'
        )

        FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            pieces_count=188,
            entry_date=self.today - timedelta(days=3),
            actual_exit_date=self.today - timedelta(days=1),
            defects_matrix={
                'colors': ['أسود', 'أبيض'],
                'sizes': ['S', 'M', 'L'],
                'cells': {
                    'أسود': {'M': {'repairs': 7, 'scrap': 2}},
                },
                'shortages': {'M': 1},
            },
        )
        FinishingRecord.objects.create(
            model=self.model,
            part_type='pants',
            pieces_count=189,
            entry_date=self.today - timedelta(days=3),
            actual_exit_date=self.today - timedelta(days=1),
            defects_matrix={
                'colors': ['أسود', 'أبيض'],
                'sizes': ['S', 'M', 'L'],
                'cells': {
                    'أسود': {'M': {'repairs': 3, 'scrap': 2}},
                    'أبيض': {'L': {'repairs': 0, 'scrap': 1}},
                },
            },
        )

    def test_expected_breakdown_multipart_with_finishing_deductions(self):
        self._seed_multipart_qc_and_finishing()
        breakdown = compute_packaging_expected_breakdown(self.model)

        self.assertTrue(breakdown['is_multi_part'])
        self.assertEqual([p['key'] for p in breakdown['parts']], ['shirt', 'pants'])

        # Black / M: shirt net = 108 - 2 - 1 = 105, pants net = 104 - 2 = 102 -> 102 sets + 3 shirt
        bm = breakdown['cells']['أسود']['M']
        self.assertEqual(bm['part_net']['shirt'], 105)
        self.assertEqual(bm['part_net']['pants'], 102)
        self.assertEqual(bm['expected_sets'], 102)
        self.assertEqual(bm['expected_leftovers']['shirt'], 3)
        self.assertEqual(bm['expected_leftovers']['pants'], 0)
        self.assertEqual(bm['total_expected_leftover'], 3)

        # White / L: shirt net = 80, pants net = 85 - 1 = 84 -> 80 sets + 4 pants
        wl = breakdown['cells']['أبيض']['L']
        self.assertEqual(wl['part_net']['shirt'], 80)
        self.assertEqual(wl['part_net']['pants'], 84)
        self.assertEqual(wl['expected_sets'], 80)
        self.assertEqual(wl['expected_leftovers']['shirt'], 0)
        self.assertEqual(wl['expected_leftovers']['pants'], 4)
        self.assertEqual(wl['total_expected_leftover'], 4)

        # Grand totals
        self.assertEqual(breakdown['total_expected_sets'], 182)
        self.assertEqual(breakdown['total_expected_leftovers'], 7)
        self.assertEqual(breakdown['expected_leftovers_by_part']['shirt'], 3)
        self.assertEqual(breakdown['expected_leftovers_by_part']['pants'], 4)
        self.assertEqual(breakdown['total_finishing_scrap'], 5)
        self.assertEqual(breakdown['total_finishing_shortages'], 1)

    def test_expected_breakdown_single_part_fallback_to_cutting(self):
        single_model = ModelItem.objects.create(
            model_code='PKG-SINGLE-01',
            model_type='بناتي',
            status='في التعبئة والتغليف',
            size_category_id=self.size_def.client_id,
            garment_composition='single_piece',
            garment_parts=['single'],
            part_stages={'single': 'packaging'},
            total_cut_pieces=90,
        )
        spread = CuttingRecord.objects.create(
            model=single_model,
            spread_number=1,
            part_type='single',
            cutter_name='مقصدار',
            pieces_per_layer=3,  # 1 per size S, M, L
            layers_count=30,
            pieces_count=90,
        )
        CuttingSpreadLayer.objects.create(
            spread=spread,
            color_name='كحلي',
            layers_count=30,
            pieces_count=90,
        )
        FinishingRecord.objects.create(
            model=single_model,
            part_type='single',
            pieces_count=90,
            defects_matrix={
                'cells': {'كحلي': {'S': {'repairs': 5, 'scrap': 2}}},
                'shortages': {'L': 1},
            },
        )
        breakdown = compute_packaging_expected_breakdown(single_model)
        self.assertFalse(breakdown['is_multi_part'])
        self.assertEqual(breakdown['cells']['كحلي']['S']['expected_sets'], 28)  # 30 - 2
        self.assertEqual(breakdown['cells']['كحلي']['M']['expected_sets'], 30)
        self.assertEqual(breakdown['cells']['كحلي']['L']['expected_sets'], 29)  # 30 - 1
        self.assertEqual(breakdown['total_expected_sets'], 87)
        self.assertEqual(breakdown['total_expected_leftovers'], 0)

    def test_packaging_variance_endpoint_and_receive_assembly_stage(self):
        self._seed_multipart_qc_and_finishing()
        pack_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='packaging',
            pieces_count=182,
            vendor_name='تعبئة وتغليف داخلي بالمصنع',
            entry_date=self.today - timedelta(days=1),
            expected_exit_date=self.today,
        )

        # 1) GET /api/assembly-stages/<id>/packaging-variance/
        get_res = self.client.get(f'/api/assembly-stages/{pack_rec.client_id}/packaging-variance/')
        self.assertEqual(get_res.status_code, status.HTTP_200_OK, get_res.data)
        self.assertEqual(get_res.data['expected_breakdown']['total_expected_sets'], 182)
        self.assertEqual(get_res.data['expected_breakdown']['total_expected_leftovers'], 7)
        self.assertEqual(get_res.data['total_packed_sets'], 0)
        self.assertEqual(get_res.data['total_variance_diff'], 0)

        # 2) PUT /api/assembly-stages/<id>/packaging-variance/ BEFORE receipt
        put_payload = {
            'packaging_variance_matrix': {
                'colors': ['أسود', 'أبيض'],
                'sizes': ['S', 'M', 'L'],
                'cells': {
                    'أسود': {
                        # Expected 102 -> actual 100 (-2 diff), actual leftover shirt = 4
                        'M': {'packed_sets': '١٠٠', 'leftovers': {'shirt': 4, 'pants': -2}},
                    },
                    'أبيض': {
                        # Expected 80 -> actual 81 (+1 diff), actual leftover pants = 3
                        'L': {'packed_sets': 81, 'leftovers': {'shirt': 0, 'pants': 3}},
                    },
                },
            }
        }
        put_res = self.client.put(
            f'/api/assembly-stages/{pack_rec.client_id}/packaging-variance/',
            put_payload,
            format='json',
        )
        self.assertEqual(put_res.status_code, status.HTTP_200_OK, put_res.data)
        self.assertEqual(put_res.data['total_packed_sets'], 181)
        self.assertEqual(put_res.data['total_actual_leftover'], 7)
        # (-2) + (+1) = -1
        self.assertEqual(put_res.data['total_variance_diff'], -1)
        # Negative leftover sanitized out
        self.assertNotIn('pants', put_res.data['packaging_variance_matrix']['cells']['أسود']['M'].get('leftovers', {}))

        pack_rec.refresh_from_db()
        self.assertEqual(pack_rec.total_packed_sets, 181)
        self.assertEqual(pack_rec.total_actual_leftover, 7)
        self.assertEqual(pack_rec.total_variance_diff, -1)

        # 3) PATCH /api/assembly-stages/<id>/packaging-variance/
        patch_res = self.client.patch(
            f'/api/assembly-stages/{pack_rec.client_id}/packaging-variance/',
            {
                'packaging_variance_matrix': {
                    'cells': {
                        'أسود': {'M': {'packed_sets': 102, 'leftovers': {'shirt': 3}}},
                        'أبيض': {'L': {'packed_sets': 80, 'leftovers': {'pants': 4}}},
                    }
                }
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK, patch_res.data)
        self.assertEqual(patch_res.data['total_packed_sets'], 182)
        self.assertEqual(patch_res.data['total_actual_leftover'], 7)
        self.assertEqual(patch_res.data['total_variance_diff'], 0)

        # 4) Receive assembly stage with updated packaging_variance_matrix
        recv_res = self.client.post(
            f'/api/models/{self.model.client_id}/receive_assembly_stage/',
            {
                'record_id': pack_rec.client_id,
                'actual_exit_date': self.today.isoformat(),
                'notes': 'تم الجرد والتعبئة',
                'packaging_variance_matrix': {
                    'cells': {
                        'أسود': {'M': {'packed_sets': 99, 'leftovers': {'shirt': 5}}},
                        'أبيض': {'L': {'packed_sets': 80, 'leftovers': {'pants': 4}}},
                    }
                },
            },
            format='json',
        )
        self.assertEqual(recv_res.status_code, status.HTTP_200_OK, recv_res.data)
        rec_data = recv_res.data['assemblyStageRecord']
        self.assertTrue(rec_data['is_completed'])
        self.assertEqual(rec_data['total_packed_sets'], 179)
        self.assertEqual(rec_data['total_actual_leftover'], 9)
        self.assertEqual(rec_data['total_variance_diff'], -3)

        self.model.refresh_from_db()
        self.assertEqual(self.model.status, 'جاهز للدَست')

        # 5) GET /api/models/<id>/packaging-expected/
        exp_res = self.client.get(f'/api/models/{self.model.client_id}/packaging-expected/')
        self.assertEqual(exp_res.status_code, status.HTTP_200_OK, exp_res.data)
        self.assertEqual(exp_res.data['expected_breakdown']['total_expected_sets'], 182)
        self.assertEqual(exp_res.data['total_packed_sets'], 179)
        self.assertEqual(exp_res.data['total_variance_diff'], -3)

    def test_expected_breakdown_custom_routing_units(self):
        custom_model = ModelItem.objects.create(
            model_code='PKG-CUSTOM-01',
            model_type='ولادي',
            status='في التعبئة والتغليف',
            routing_mode='custom',
            size_category_id=self.size_def.client_id,
        )
        grp = ModelRoutingGroup.objects.create(
            model_item=custom_model, name='طقم تيشرت', garment_type='shirt', sort_order=0
        )
        pc_top = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=grp, name='صدر وظهر', sort_order=0
        )
        pc_pants = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=None, name='شورت', sort_order=1
        )
        QCRecord.objects.create(
            model=custom_model, stage='after_sewing', part_type='shirt',
            routing_piece=pc_top, routing_step_index=1, cycle_number=1,
            color_name='أحمر', size='M', counted_pieces=55, defect_pieces=0, checked_by='فاحص'
        )
        QCRecord.objects.create(
            model=custom_model, stage='after_sewing', part_type='pants',
            routing_piece=pc_pants, routing_step_index=1, cycle_number=1,
            color_name='أحمر', size='M', counted_pieces=50, defect_pieces=0, checked_by='فاحص'
        )
        FinishingRecord.objects.create(
            model=custom_model,
            part_type=f'grp-{grp.pk}',
            routing_group=grp,
            pieces_count=55,
            defects_matrix={'cells': {'أحمر': {'M': {'repairs': 1, 'scrap': 2}}}},
        )

        breakdown = compute_packaging_expected_breakdown(custom_model)
        self.assertTrue(breakdown['is_multi_part'])
        cell = breakdown['cells']['أحمر']['M']
        self.assertEqual(cell['expected_sets'], 50)
        self.assertEqual(cell['expected_leftovers'][f'grp-{grp.pk}'], 3)  # 55 - 2 - 50
        self.assertEqual(cell['expected_leftovers'][f'pc-{pc_pants.pk}'], 0)
