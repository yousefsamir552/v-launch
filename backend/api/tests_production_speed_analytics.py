import json
from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AssemblyDailyProductionEntry,
    AssemblyStageRecord,
    CuttingRecord,
    DozenProductionLog,
    DozenProductionRun,
    FactoryBrand,
    FinishingDailyProductionEntry,
    FinishingRecord,
    HREmployee,
    HRJobTitle,
    ModelItem,
    Role,
    UserProfile,
)


class ProductionSpeedAnalyticsTests(TestCase):
    def setUp(self):
        self.today = timezone.localdate()
        self.yesterday = self.today - timedelta(days=1)

        # Roles & Users
        self.reports_role = Role.objects.create(
            name='محلل تقارير',
            permissions_json={'reports_view': True, 'can_reports': True},
        )
        self.denied_role = Role.objects.create(
            name='موظف بدون تقارير',
            permissions_json={'design_view': True, 'reports_view': False, 'can_reports': False},
        )

        self.viewer = UserProfile(
            username='speed_viewer',
            real_name='عارض التقارير',
            role=self.reports_role,
            role_title=self.reports_role.name,
            auth_token='tok-speed-viewer-111',
            is_active=True,
        )
        self.viewer.set_password('pass1234')
        self.viewer.save()

        self.denied_user = UserProfile(
            username='speed_denied',
            real_name='بدون صلاحية تقارير',
            role=self.denied_role,
            role_title=self.denied_role.name,
            auth_token='tok-speed-denied-222',
            is_active=True,
        )
        self.denied_user.set_password('pass1234')
        self.denied_user.save()

        self.sudo_user = UserProfile(
            username='sudo',
            real_name='مدير الطوارئ',
            role=self.denied_role,
            is_sudo=True,
            is_active=True,
            auth_token='tok-speed-sudo-999',
        )
        self.sudo_user.set_password('sudopass123')
        self.sudo_user.save()

        # Brands & Models
        self.brand_a = FactoryBrand.objects.create(name='جونيور كيدز')
        self.brand_b = FactoryBrand.objects.create(name='بيبي ستار')

        # 2-piece model (shirt + pants)
        self.model_2p = ModelItem.objects.create(
            model_code='SPD-2P-100',
            model_type='ولادي',
            factory=self.brand_a,
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            qc_shirt_pieces=240,
            qc_pants_pieces=240,
            total_cut_pieces=240,
        )
        # 1-piece model
        self.model_1p = ModelItem.objects.create(
            model_code='SPD-1P-200',
            model_type='بناتي',
            factory=self.brand_b,
            garment_composition='tshirt_only',
            garment_parts=['shirt'],
            qc_shirt_pieces=120,
            total_cut_pieces=120,
        )

        # HR Jobs & Employees WITH sensitive salary / national_id / phone to verify ZERO leakage
        self.job_fin = HRJobTitle.objects.create(title='عامل تشطيب', department='finishing')
        self.job_iron = HRJobTitle.objects.create(title='عامل مكواة', department='ironing')
        self.job_pack = HRJobTitle.objects.create(title='عامل تغليف', department='packaging')

        self.emp_fin_1 = HREmployee.objects.create(
            employee_code='EMP-101',
            name='محمد علي',
            job=self.job_fin,
            monthly_salary=8750.50,
            national_id='29901011234567',
            phone='01099887766',
            is_active=True,
        )
        self.emp_fin_2 = HREmployee.objects.create(
            employee_code='EMP-102',
            name='سارة محمود',
            job=self.job_fin,
            monthly_salary=9200.00,
            national_id='29802029876543',
            phone='01122334455',
            is_active=True,
        )
        self.emp_iron_1 = HREmployee.objects.create(
            employee_code='EMP-201',
            name='طارق حسن',
            job=self.job_iron,
            monthly_salary=7400.00,
            national_id='29703031122334',
            phone='01233445566',
            is_active=True,
        )
        self.emp_pack_1 = HREmployee.objects.create(
            employee_code='EMP-301',
            name='نهى عادل',
            job=self.job_pack,
            monthly_salary=6800.00,
            national_id='29604045566778',
            phone='01544556677',
            is_active=True,
        )

    def _client_for(self, profile: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return c

    def test_rbac_guard_and_zero_hr_pii_salary_leakage(self):
        # Unauthenticated -> 403/401
        res_anon = APIClient().get('/api/reports/production-speed/?departments=finishing')
        self.assertIn(res_anon.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        # Denied user without reports permission -> 403
        res_denied = self._client_for(self.denied_user).get(
            '/api/reports/production-speed/?departments=finishing'
        )
        self.assertEqual(res_denied.status_code, status.HTTP_403_FORBIDDEN)

        # Authorized reports_view user -> 200
        res_ok = self._client_for(self.viewer).get(
            '/api/reports/production-speed/?departments=finishing,ironing,packaging'
        )
        self.assertEqual(res_ok.status_code, status.HTTP_200_OK)

        # Sudo user -> 200
        res_sudo = self._client_for(self.sudo_user).get(
            '/api/reports/production-speed/?departments=finishing,ironing,packaging'
        )
        self.assertEqual(res_sudo.status_code, status.HTTP_200_OK)

        # Verify ZERO HR salary, national_id, or phone PII anywhere in response JSON
        payload_text = json.dumps(res_ok.json(), ensure_ascii=False)
        for forbidden_key in (
            'monthly_salary',
            'salary',
            'national_id',
            'phone',
            'birth_date',
            'hire_date',
            'termination_date',
        ):
            self.assertNotIn(forbidden_key, payload_text)
        for secret_val in (
            '8750',
            '9200',
            '7400',
            '6800',
            '29901011234567',
            '29802029876543',
            '01099887766',
        ):
            self.assertNotIn(secret_val, payload_text)

    def test_finishing_worker_aggregation_stage_task_filter_and_no_double_count(self):
        # Finishing record that has BOTH daily entries AND actual_exit_date -> must NOT double-count!
        fin_rec = FinishingRecord.objects.create(
            model=self.model_2p,
            part_type='shirt',
            piece_label='تيشرت',
            pieces_count=200,
            entry_date=self.yesterday,
            actual_exit_date=self.today,
        )
        FinishingDailyProductionEntry.objects.create(
            finishing_record=fin_rec,
            work_date=self.yesterday,
            employee=self.emp_fin_1,
            worker_name='محمد علي',
            color_name='أحمر',
            size_name='4',
            quantity=120,
            stage_task='قص فتلة',
        )
        FinishingDailyProductionEntry.objects.create(
            finishing_record=fin_rec,
            work_date=self.today,
            employee=self.emp_fin_1,
            worker_name='محمد علي',
            color_name='كحلي',
            size_name='6',
            quantity=60,
            stage_task='زراير',
        )
        FinishingDailyProductionEntry.objects.create(
            finishing_record=fin_rec,
            work_date=self.today,
            employee=self.emp_fin_2,
            worker_name='سارة محمود',
            color_name='أحمر',
            size_name='6',
            quantity=80,
            stage_task='قص فتلة',
        )

        client = self._client_for(self.viewer)
        res = client.get('/api/reports/production-speed/?departments=finishing&period=7d&unit=piece')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        data = res.json()

        # Total must be 120 + 60 + 80 = 260 (NOT +200 from actual_exit_date!)
        self.assertEqual(data['kpis']['total'], 260)
        self.assertEqual(data['kpis']['operations_count'], 3)
        self.assertEqual(set(data['available_stage_tasks']), {'قص فتلة', 'زراير'})

        # Leaderboard ranked: emp_fin_1 (180) #1, emp_fin_2 (80) #2
        lb = data['worker_leaderboard']
        self.assertEqual(len(lb), 2)
        self.assertEqual(lb[0]['key'], f'emp:{self.emp_fin_1.id}')
        self.assertEqual(lb[0]['total'], 180)
        self.assertEqual(lb[0]['active_days'], 2)
        self.assertEqual(lb[0]['daily_average'], 90)
        self.assertEqual(lb[0]['peak_value'], 120)
        self.assertEqual(lb[1]['key'], f'emp:{self.emp_fin_2.id}')
        self.assertEqual(lb[1]['total'], 80)

        # Multi-worker by_worker in today's bucket
        today_bucket = next(b for b in data['buckets'] if b['key'] == self.today.isoformat())
        self.assertEqual(today_bucket['by_worker'][f'emp:{self.emp_fin_1.id}'], 60)
        self.assertEqual(today_bucket['by_worker'][f'emp:{self.emp_fin_2.id}'], 80)

        # Filter by stage_tasks='قص فتلة' -> 120 (emp_fin_1) + 80 (emp_fin_2) = 200
        res_task = client.get(
            '/api/reports/production-speed/?departments=finishing&period=7d&unit=piece&stage_tasks=قص فتلة'
        )
        self.assertEqual(res_task.status_code, status.HTTP_200_OK)
        self.assertEqual(res_task.json()['kpis']['total'], 200)
        self.assertEqual(res_task.json()['kpis']['operations_count'], 2)

        # Filter by workers=emp_fin_2 only -> 80
        res_w = client.get(
            f'/api/reports/production-speed/?departments=finishing&period=7d&unit=piece&workers=emp:{self.emp_fin_2.id}'
        )
        self.assertEqual(res_w.status_code, status.HTTP_200_OK)
        self.assertEqual(res_w.json()['kpis']['total'], 80)
        self.assertEqual(len(res_w.json()['worker_leaderboard']), 1)

    def test_ironing_and_packaging_worker_aggregation_and_unit_conversions(self):
        # Ironing: 2-piece model, 120 pieces logged by emp_iron_1 (= 60 sets = 5 dozens)
        iron_rec = AssemblyStageRecord.objects.create(
            model=self.model_2p,
            stage='ironing',
            part_type='shirt',
            piece_label='تيشرت',
            pieces_count=120,
            entry_date=self.today,
        )
        AssemblyDailyProductionEntry.objects.create(
            assembly_record=iron_rec,
            work_date=self.today,
            employee=self.emp_iron_1,
            worker_name='طارق حسن',
            color_name='أبيض',
            size_name='8',
            quantity=120,
            stage_task='كي بخار',
        )

        # Packaging: 2-piece model, 48 sets logged by emp_pack_1 (= 96 pieces = 48 sets = 4 dozens)
        pack_rec = AssemblyStageRecord.objects.create(
            model=self.model_2p,
            stage='packaging',
            part_type='',
            piece_label='طقم كامل',
            pieces_count=48,
            entry_date=self.today,
        )
        AssemblyDailyProductionEntry.objects.create(
            assembly_record=pack_rec,
            work_date=self.today,
            employee=self.emp_pack_1,
            worker_name='نهى عادل',
            color_name='أبيض',
            size_name='كل المقاسات',
            quantity=48,
            stage_task='تطبيق وتكييس',
        )

        client = self._client_for(self.viewer)

        # Ironing units: piece=120, set=60, dozen=5, model=1
        r_iron_pcs = client.get('/api/reports/production-speed/?departments=ironing&period=7d&unit=piece').json()
        r_iron_set = client.get('/api/reports/production-speed/?departments=ironing&period=7d&unit=set').json()
        r_iron_dzn = client.get('/api/reports/production-speed/?departments=ironing&period=7d&unit=dozen').json()
        r_iron_mod = client.get('/api/reports/production-speed/?departments=ironing&period=7d&unit=model').json()
        self.assertEqual(r_iron_pcs['kpis']['total'], 120)
        self.assertEqual(r_iron_set['kpis']['total'], 60)
        self.assertEqual(r_iron_dzn['kpis']['total'], 5)
        self.assertEqual(r_iron_mod['kpis']['total'], 1)
        self.assertEqual(r_iron_pcs['worker_leaderboard'][0]['key'], f'emp:{self.emp_iron_1.id}')

        # Packaging alias 'packing' normalizes to 'packaging' and converts 48 sets -> 96 pieces / 48 sets / 4 dozens
        r_pack_pcs = client.get('/api/reports/production-speed/?departments=packing&period=7d&unit=piece').json()
        r_pack_set = client.get('/api/reports/production-speed/?departments=packaging&period=7d&unit=set').json()
        r_pack_dzn = client.get('/api/reports/production-speed/?departments=packaging&period=7d&unit=dozen').json()
        self.assertEqual(r_pack_pcs['departments'], ['packaging'])
        self.assertEqual(r_pack_pcs['kpis']['total'], 96)
        self.assertEqual(r_pack_set['kpis']['total'], 48)
        self.assertEqual(r_pack_dzn['kpis']['total'], 4)
        self.assertEqual(r_pack_pcs['worker_leaderboard'][0]['key'], f'emp:{self.emp_pack_1.id}')

    def test_cutting_whitespace_normalized_workers_and_multi_department_comparison(self):
        # Two spreads with irregular spacing in cutter_name ("أحمد  سمير " vs "أحمد سمير") -> must unify!
        CuttingRecord.objects.create(
            model=self.model_2p,
            part_type='shirt',
            cutter_name='  أحمد   سمير ',
            spreader_name='كريم فتحي',
            pieces_count=100,
            is_sub_cut=False,
        )
        CuttingRecord.objects.create(
            model=self.model_1p,
            part_type='shirt',
            cutter_name='أحمد سمير',
            spreader_name='',
            pieces_count=60,
            is_sub_cut=False,
        )
        # Sub-cut must be excluded
        CuttingRecord.objects.create(
            model=self.model_1p,
            part_type='shirt',
            cutter_name='أحمد سمير',
            pieces_count=40,
            is_sub_cut=True,
        )

        # Also add finishing + ironing entries for multi-department comparison
        fin_rec = FinishingRecord.objects.create(
            model=self.model_2p, part_type='shirt', pieces_count=80, entry_date=self.today
        )
        FinishingDailyProductionEntry.objects.create(
            finishing_record=fin_rec,
            work_date=self.today,
            employee=self.emp_fin_1,
            worker_name='محمد علي',
            quantity=80,
        )
        iron_rec = AssemblyStageRecord.objects.create(
            model=self.model_1p, stage='ironing', part_type='shirt', pieces_count=50, entry_date=self.today
        )
        AssemblyDailyProductionEntry.objects.create(
            assembly_record=iron_rec,
            work_date=self.today,
            employee=self.emp_iron_1,
            worker_name='طارق حسن',
            quantity=50,
        )

        client = self._client_for(self.viewer)

        # 1) Cutting worker normalization check
        r_cut = client.get('/api/reports/production-speed/?departments=cutting&period=7d&unit=piece').json()
        self.assertEqual(r_cut['kpis']['total'], 160)  # 100 + 60, sub-cut excluded, spreader not double-counted
        cut_workers = [w for w in r_cut['worker_leaderboard'] if w['name'] == 'أحمد سمير']
        self.assertEqual(len(cut_workers), 1)
        self.assertEqual(cut_workers[0]['total'], 160)
        self.assertEqual(cut_workers[0]['role_hint'], 'مقصدار')

        spreader_rows = [w for w in r_cut['worker_leaderboard'] if w['name'] == 'كريم فتحي']
        self.assertEqual(len(spreader_rows), 1)
        self.assertEqual(spreader_rows[0]['total'], 100)
        self.assertEqual(spreader_rows[0]['role_hint'], 'فراش')

        # 2) Multi-department comparison: departments=cutting,finishing,ironing
        r_multi = client.get(
            '/api/reports/production-speed/?departments=cutting,finishing,ironing&period=7d&unit=piece'
        ).json()
        self.assertEqual(r_multi['departments'], ['cutting', 'finishing', 'ironing'])
        self.assertEqual(r_multi['kpis']['total'], 290)  # 160 + 80 + 50
        self.assertEqual(r_multi['kpis']['distinct_models_count'], 2)

        today_bucket = next(b for b in r_multi['buckets'] if b['key'] == self.today.isoformat())
        self.assertEqual(today_bucket['by_department']['cutting'], 160)
        self.assertEqual(today_bucket['by_department']['finishing'], 80)
        self.assertEqual(today_bucket['by_department']['ironing'], 50)

        dept_map = {ds['department']: ds['total'] for ds in r_multi['department_summaries']}
        self.assertEqual(dept_map, {'cutting': 160, 'finishing': 80, 'ironing': 50})

        # 3) Brand filter (brand_b only: cutting 60 + ironing 50 = 110)
        r_brand = client.get(
            f'/api/reports/production-speed/?departments=cutting,finishing,ironing&period=7d&unit=piece&brand={self.brand_b.name}'
        ).json()
        self.assertEqual(r_brand['kpis']['total'], 110)

        # 4) Model unit conversion across multi-department comparison -> 2 distinct models
        r_models = client.get(
            '/api/reports/production-speed/?departments=cutting,finishing,ironing&period=7d&unit=model'
        ).json()
        self.assertEqual(r_models['kpis']['total'], 2)

    def test_saved_monitors_ui_preferences_persistence_for_regular_and_sudo(self):
        sample_monitors = [
            {
                'id': 'mon-fin-1',
                'name': 'تشطيب العمال',
                'department': 'finishing',
                'unit': 'piece',
                'period': '30d',
                'granularity': 'daily',
                'brand': '',
                'workers': [f'emp:{self.emp_fin_1.id}'],
                'stage_tasks': ['قص فتلة'],
            },
            {
                'id': 'mon-pack-2',
                'name': 'سرعة التعبئة',
                'department': 'packing',  # should normalize to 'packaging'
                'unit': 'sets',           # should normalize to 'set'
                'period': '14d',
                'granularity': 'weekly',
                'brand': 'جونيور كيدز',
                'workers': [],
                'stage_tasks': [],
            },
        ]

        for profile in (self.viewer, self.sudo_user):
            c = self._client_for(profile)
            res = c.post(
                '/api/auth/update_profile/',
                {'ui_preferences': {'production_speed_monitors': sample_monitors}},
                format='json',
            )
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
            saved = res.json()['user']['ui_preferences']['production_speed_monitors']
            self.assertEqual(len(saved), 2)
            self.assertEqual(saved[0]['department'], 'finishing')
            self.assertEqual(saved[1]['department'], 'packaging')
            self.assertEqual(saved[1]['unit'], 'set')

            # Persists across /api/auth/me/
            me_res = c.get('/api/auth/me/')
            self.assertEqual(me_res.status_code, status.HTTP_200_OK)
            self.assertEqual(
                len(me_res.json()['user']['ui_preferences']['production_speed_monitors']), 2
            )
