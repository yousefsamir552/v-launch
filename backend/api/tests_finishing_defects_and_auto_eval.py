from datetime import date, timedelta
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    FinishingRecord,
    ModelItem,
    RANK_LEVEL_ONE,
    Role,
    SewingDispatch,
    UserProfile,
    Workshop,
    WorkshopEvaluation,
    WORKSHOP_EVALUATION_CRITERIA,
    compute_repairs_score,
    compute_scrap_score,
    compute_sewing_weighted_score,
    compute_timeliness_score,
)
from .reports import get_workshop_evaluations_report
from .serializers import WorkshopEvaluationSerializer


def _make_admin_client(username='fin_eval_admin'):
    role, _ = Role.objects.get_or_create(
        name=f'role-{username}',
        defaults={
            'permissions_json': {
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
                'sewing_view': True,
                'sewing_edit': True,
                'reports_view': True,
                'reports_edit': True,
                'manage_permissions': True,
            },
            'rank_level': RANK_LEVEL_ONE,
        },
    )
    user = UserProfile(
        username=username,
        real_name='مدير الاختبار',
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


class FinishingDefectsAndAutoEvalTests(TestCase):
    def setUp(self):
        self.client, self.user = _make_admin_client()
        self.today = date.today()
        self.sew_ws = Workshop.objects.create(name='ورشة النيل للمكن', workshop_type=['sewing'])
        self.fin_ws = Workshop.objects.create(name='ورشة الفجر للتشطيب', workshop_type=['finishing'])
        self.model = ModelItem.objects.create(
            model_code='FIN-DEF-01',
            model_type='ولادي',
            status='في التشطيب',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            total_cut_pieces=200,
        )

    def test_pure_auto_scoring_formulas(self):
        # Timeliness thresholds: <=0 -> 5, 1-2 -> 4, 3-4 -> 3, 5-6 -> 2, >=7 -> 1
        d0 = self.today
        self.assertEqual(compute_timeliness_score(d0, d0 - timedelta(days=1)), 5.0)
        self.assertEqual(compute_timeliness_score(d0, d0), 5.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=1)), 4.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=2)), 4.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=3)), 3.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=4)), 3.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=5)), 2.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=6)), 2.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=7)), 1.0)
        self.assertEqual(compute_timeliness_score(d0, d0 + timedelta(days=15)), 1.0)
        self.assertIsNone(compute_timeliness_score(None, d0))

        # Repairs score: <=2% -> 5.0, >=10% -> 1.0, linear in between
        self.assertEqual(compute_repairs_score(0.0), 5.0)
        self.assertEqual(compute_repairs_score(1.9), 5.0)
        self.assertEqual(compute_repairs_score(2.0), 5.0)
        self.assertEqual(compute_repairs_score(6.0), 3.0)
        self.assertEqual(compute_repairs_score(10.0), 1.0)
        self.assertEqual(compute_repairs_score(14.5), 1.0)

        # Scrap score: <=0.5% -> 5.0, >=3% -> 1.0, linear in between
        self.assertEqual(compute_scrap_score(0.0), 5.0)
        self.assertEqual(compute_scrap_score(0.49), 5.0)
        self.assertEqual(compute_scrap_score(0.5), 5.0)
        self.assertEqual(compute_scrap_score(1.75), 3.0)
        self.assertEqual(compute_scrap_score(3.0), 1.0)
        self.assertEqual(compute_scrap_score(5.5), 1.0)

        # Weighted sewing overall score: 45% scrap + 30% repairs + 25% timeliness
        self.assertEqual(compute_sewing_weighted_score(5.0, 3.0, 4.0), 4.15)
        # Missing finishing data: uses timeliness alone without zeroing
        self.assertEqual(compute_sewing_weighted_score(None, None, 4.0), 4.0)
        self.assertIsNone(compute_sewing_weighted_score(None, None, None))

    def test_deprecated_criteria_removed_and_legacy_evaluations_still_readable(self):
        sewing_keys = [k for k, _ in WORKSHOP_EVALUATION_CRITERIA['sewing']]
        self.assertNotIn('overlock_cleanliness', sewing_keys)
        self.assertNotIn('size_compliance', sewing_keys)

        finishing_keys = [k for k, _ in WORKSHOP_EVALUATION_CRITERIA['finishing']]
        self.assertEqual(finishing_keys, ['finishing_quality', 'delivery_timeliness'])

        # Simulate a legacy evaluation stored in DB with removed keys
        legacy_ev = WorkshopEvaluation.objects.create(
            workshop=self.sew_ws,
            workshop_name=self.sew_ws.name,
            stage='sewing',
            model=self.model,
            delivery_timeliness=4,
            work_quality=5,
            finishing_quality=4,
            criteria_scores={
                'sewing_quality': 5,
                'overlock_cleanliness': 3,
                'size_compliance': 4,
                'delivery_timeliness': 4,
            },
            evaluated_by='مستخدم قديم',
        )
        data = WorkshopEvaluationSerializer(legacy_ev).data
        self.assertEqual(set(data['criteria_scores'].keys()), {'sewing_quality', 'delivery_timeliness'})
        self.assertEqual(data['overall_score'], 4.5)

    def test_defects_matrix_persistence_on_edit_and_receive(self):
        rec = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            pieces_count=200,
            vendor_name=self.fin_ws.name,
            workshop=self.fin_ws,
            entry_date=self.today - timedelta(days=2),
            expected_exit_date=self.today,
        )

        # Update via dedicated defects endpoint BEFORE receipt
        payload = {
            'defects_matrix': {
                'colors': ['أسود', 'أبيض'],
                'sizes': ['S', 'M', 'L'],
                'cells': {
                    'أسود': {
                        'S': {'repairs': 4, 'scrap': 1},
                        'M': {'repairs': 2, 'scrap': 0},
                    },
                    'أبيض': {
                        'L': {'repairs': -3, 'scrap': 2},  # negative sanitized to 0
                    },
                },
                'shortages': {'S': 1, 'L': 2},
            }
        }
        res = self.client.put(
            f'/api/finishing-records/{rec.client_id}/defects/',
            payload,
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['total_repairs'], 6)
        self.assertEqual(res.data['total_scrap'], 3)
        self.assertEqual(res.data['total_shortages'], 3)

        rec.refresh_from_db()
        self.assertEqual(rec.total_repairs, 6)
        self.assertEqual(rec.total_scrap, 3)
        self.assertEqual(rec.total_shortages, 3)

        # Receive finishing with updated defects matrix
        recv_payload = {
            'record_id': rec.client_id,
            'actual_exit_date': self.today.isoformat(),
            'notes': 'تم الاستلام والفحص',
            'defects_matrix': {
                'colors': ['أسود'],
                'sizes': ['S', 'M'],
                'cells': {
                    'أسود': {
                        'S': {'repairs': 10, 'scrap': 2},
                        'M': {'repairs': 2, 'scrap': 1},
                    }
                },
                'shortages': {'M': 4},
            },
        }
        recv_res = self.client.post(
            f'/api/models/{self.model.client_id}/receive_finishing/',
            recv_payload,
            format='json',
        )
        self.assertEqual(recv_res.status_code, status.HTTP_200_OK, recv_res.data)
        f_data = recv_res.data['finishingRecord']
        self.assertEqual(f_data['total_repairs'], 12)
        self.assertEqual(f_data['total_scrap'], 3)
        self.assertEqual(f_data['total_shortages'], 4)
        self.assertTrue(f_data['is_received'])

    def test_automatic_sewing_and_finishing_evaluation_report(self):
        # Sewing dispatch delivered 2 days late -> timeliness = 4.0★
        SewingDispatch.objects.create(
            model=self.model,
            workshop_name=self.sew_ws.name,
            workshop=self.sew_ws,
            piece_type='shirt',
            pieces_count=200,
            received_pieces=200,
            expected_delivery_date=self.today - timedelta(days=2),
            received_date=self.today,
            status='تم الاستلام',
        )

        # Finishing record for same (model, shirt): 200 pcs, 12 repairs (6.0% -> 3.0★), 3.5 -> let's use 3.5%?
        # With 200 pcs: 12 repairs = 6.0% -> repairs_score = 3.0★; 1 scrap = 0.5% -> scrap_score = 5.0★
        # Weighted sewing overall = 0.45*5.0 + 0.30*3.0 + 0.25*4.0 = 2.25 + 0.90 + 1.00 = 4.15★
        fin_rec = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            pieces_count=200,
            vendor_name=self.fin_ws.name,
            workshop=self.fin_ws,
            entry_date=self.today - timedelta(days=4),
            expected_exit_date=self.today - timedelta(days=3),
            actual_exit_date=self.today,  # 3 days late -> timeliness = 3.0★
            defects_matrix={
                'cells': {'أسود': {'M': {'repairs': 12, 'scrap': 1}}},
                'shortages': {'M': 2},
            },
        )
        # Manual finishing_quality evaluation = 5★
        WorkshopEvaluation.objects.create(
            workshop=self.fin_ws,
            workshop_name=self.fin_ws.name,
            stage='finishing',
            model=self.model,
            finishing_record=fin_rec,
            delivery_timeliness=5,
            work_quality=5,
            finishing_quality=5,
            criteria_scores={'finishing_quality': 5, 'delivery_timeliness': 3},
        )

        # Second sewing workshop with NO finishing data yet -> fair fallback to timeliness only (5.0★)
        sew_ws_2 = Workshop.objects.create(name='ورشة الصفا بدون تشطيب', workshop_type=['sewing'])
        SewingDispatch.objects.create(
            model=self.model,
            workshop_name=sew_ws_2.name,
            workshop=sew_ws_2,
            piece_type='pants',
            pieces_count=100,
            received_pieces=100,
            expected_delivery_date=self.today,
            received_date=self.today,  # on time -> 5.0★
            status='تم الاستلام',
        )

        report = get_workshop_evaluations_report(category='all')
        by_key = {(w['workshop_name'], w['category']): w for w in report['workshops']}

        sew_row = by_key[(self.sew_ws.name, 'sewing')]
        self.assertTrue(sew_row['is_auto_rated'])
        self.assertEqual(sew_row['repairs_pieces'], 12)
        self.assertEqual(sew_row['scrap_pieces'], 1)
        self.assertEqual(sew_row['finishing_shortages_pieces'], 2)
        self.assertEqual(sew_row['repairs_rate_pct'], 6.0)
        self.assertEqual(sew_row['repairs_score'], 3.0)
        self.assertEqual(sew_row['scrap_rate_pct'], 0.5)
        self.assertEqual(sew_row['scrap_score'], 5.0)
        self.assertEqual(sew_row['auto_timeliness_score'], 4.0)
        self.assertEqual(sew_row['overall_avg'], 4.15)

        sew2_row = by_key[(sew_ws_2.name, 'sewing')]
        self.assertTrue(sew2_row['is_auto_rated'])
        self.assertIsNone(sew2_row['repairs_score'])
        self.assertIsNone(sew2_row['scrap_score'])
        self.assertEqual(sew2_row['auto_timeliness_score'], 5.0)
        self.assertEqual(sew2_row['overall_avg'], 5.0)

        fin_row = by_key[(self.fin_ws.name, 'finishing')]
        self.assertEqual(fin_row['auto_timeliness_score'], 3.0)
        self.assertEqual(fin_row['criteria_averages']['finishing_quality'], 5.0)
        self.assertEqual(fin_row['criteria_averages']['delivery_timeliness'], 3.0)
        self.assertEqual(fin_row['overall_avg'], 4.0)  # (5.0 + 3.0) / 2
