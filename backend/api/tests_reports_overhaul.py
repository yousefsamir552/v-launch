from datetime import date, timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    Accessory,
    AccessoryType,
    AssemblyStageRecord,
    CuttingRecord,
    DozenProductionLog,
    DozenProductionRun,
    Fabric,
    FabricColor,
    FabricTransaction,
    FactoryBrand,
    FinishingRecord,
    FinishedGoodsStock,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelTimeline,
    PrintDispatch,
    QCRecord,
    RANK_LEVEL_TWO,
    ReportVelocityMonitor,
    Role,
    SewingDispatch,
    SizeDef,
    UserProfile,
    Workshop,
    WorkshopEvaluation,
)
from .reports import (
    get_models_report,
    get_velocity_monitor_report,
    get_workshop_evaluations_report,
)
from .services import ensure_initial_seed


class ReportsOverhaulTestSuite(TestCase):
    def setUp(self):
        ensure_initial_seed()
        self.today = date.today()

        # Sudo user
        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-rep-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        # Regular reports viewer user A
        self.reports_role = Role.objects.create(
            name='مدير تقارير اختباري',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'can_reports': True, 'reports_view': True},
        )
        self.user_a = UserProfile.objects.create(
            username='rep_user_a',
            real_name='أحمد تقارير',
            role=self.reports_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-rep-user-a',
        )
        self.user_b = UserProfile.objects.create(
            username='rep_user_b',
            real_name='محمود تقارير',
            role=self.reports_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-rep-user-b',
        )

        # User without reports permission
        self.no_rep_role = Role.objects.create(
            name='بدون تقارير',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'can_reports': False, 'reports_view': False},
        )
        self.denied_user = UserProfile.objects.create(
            username='rep_denied',
            real_name='مستخدم محظور',
            role=self.no_rep_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-rep-denied',
        )

        # Brands & Sizes
        self.brand_a = FactoryBrand.objects.create(name='براند النخبة', is_active=True)
        self.brand_b = FactoryBrand.objects.create(name='براند الصيف', is_active=True)
        self.size_baby = SizeDef.objects.create(name='بيبي', values='0-3,3-6')
        self.size_kids = SizeDef.objects.create(name='أطفال', values='2,4,6')

    def _client_for(self, user_profile):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {user_profile.auth_token}')
        return client

    # ------------------------------------------------------------------
    # TAB 1: Cumulative Milestones, Dynamic Routing Awareness, Brand/Date Filters, Bar Drill-Down
    # ------------------------------------------------------------------
    def test_tab1_cumulative_milestones_dynamic_routing_and_filters(self):
        # M1: Legacy model still in design (0 cut)
        m1 = ModelItem.objects.create(
            model_code='M-DES-01',
            model_type='ولادي',
            factory=self.brand_a,
            size_category_id=self.size_baby.client_id,
            status='مرحلة التصميم',
            garment_composition='two_pieces',
            total_cut_pieces=0,
        )

        # M2: Custom Dynamic Routing model WITH printing — completed cutting & printing, currently in sewing
        m2 = ModelItem.objects.create(
            model_code='M-CUS-PRT',
            model_type='بناتي',
            factory=self.brand_a,
            size_category_id=self.size_baby.client_id,
            status='في قسم المكن',
            routing_mode='custom',
            garment_composition='two_pieces',
            total_cut_pieces=200,
        )
        grp2 = ModelRoutingGroup.objects.create(model_item=m2, name='تيشرت')
        pc2 = ModelRoutingPiece.objects.create(
            model_item=m2, group=grp2, name='صدر', current_step_index=4
        )
        ModelRoutingStep.objects.create(piece=pc2, step_index=1, stage_key='design')
        ModelRoutingStep.objects.create(piece=pc2, step_index=2, stage_key='cutting')
        ModelRoutingStep.objects.create(piece=pc2, step_index=3, stage_key='printing')
        ModelRoutingStep.objects.create(piece=pc2, step_index=4, stage_key='sewing')
        ModelRoutingStep.objects.create(piece=pc2, step_index=5, stage_key='dozens')

        # M3: Custom Dynamic Routing model WITHOUT printing at all — completed sewing & entered dozens
        m3 = ModelItem.objects.create(
            model_code='M-CUS-NOPRT',
            model_type='بناتي',
            factory=self.brand_a,
            size_category_id=self.size_kids.client_id,
            status='مكتمل الإنتاج',
            routing_mode='custom',
            garment_composition='tshirt_only',
            total_cut_pieces=150,
        )
        pc3 = ModelRoutingPiece.objects.create(
            model_item=m3, name='قطعة سادة', current_step_index=5
        )
        ModelRoutingStep.objects.create(piece=pc3, step_index=1, stage_key='design')
        ModelRoutingStep.objects.create(piece=pc3, step_index=2, stage_key='cutting')
        ModelRoutingStep.objects.create(piece=pc3, step_index=3, stage_key='sewing')
        ModelRoutingStep.objects.create(piece=pc3, step_index=4, stage_key='dozens')
        DozenProductionRun.objects.create(model=m3, actual_pieces=144)

        # M4: Legacy model in Brand B that skipped printing explicitly and completed sewing
        m4 = ModelItem.objects.create(
            model_code='M-LEG-SKIP',
            model_type='ولادي',
            factory=self.brand_b,
            size_category_id=self.size_kids.client_id,
            status='في التشطيب',
            garment_composition='two_pieces',
            total_cut_pieces=100,
        )
        ModelTimeline.objects.create(
            model=m4,
            stage='المطابع والتطريز',
            title='تخطي المطابع',
            details={'phase_type': 'printing_skipped'},
        )
        # Age M4 back 60 days so period='30d' excludes it
        old_dt = timezone.now() - timedelta(days=60)
        ModelItem.objects.filter(pk=m4.pk).update(created_at=old_dt)

        # 1) Full report (all brands, all time)
        res = self._client_for(self.user_a).get('/api/reports/models/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        data = res.json()
        ms = {m['key']: m for m in data['milestones']}

        self.assertEqual(ms['design']['completed_count'], 4)
        self.assertEqual(ms['cut']['completed_count'], 3)  # M2, M3, M4
        # Only M1 (legacy in design) and M2 (custom with printing) have printing applicable!
        # M3 (custom no-print) and M4 (legacy skipped print) MUST NOT penalize applicable_count.
        self.assertEqual(ms['printed']['applicable_count'], 2)
        self.assertEqual(ms['printed']['completed_count'], 1)  # M2 completed printing
        self.assertEqual(ms['printed']['percent'], 50)
        self.assertEqual(ms['sewn']['completed_count'], 2)  # M3, M4
        self.assertEqual(ms['dozens']['completed_count'], 1)  # M3

        # 2) Interactive milestone filtering: milestone=cut
        res_cut = self._client_for(self.user_a).get('/api/reports/models/?milestone=cut')
        self.assertEqual(res_cut.status_code, status.HTTP_200_OK)
        cut_data = res_cut.json()
        self.assertEqual(cut_data['active_milestone'], 'cut')
        self.assertEqual(cut_data['totals']['models'], 3)
        self.assertEqual(cut_data['totals']['girls_models'], 2)
        self.assertEqual(cut_data['totals']['boys_models'], 1)
        self.assertEqual(cut_data['totals']['pieces'], 450)
        # Milestone counts themselves still show full baseline (4 designed)
        ms_cut = {m['key']: m for m in cut_data['milestones']}
        self.assertEqual(ms_cut['design']['completed_count'], 4)

        # 3) Brand filter: Brand B only -> M4 only
        res_brand = self._client_for(self.user_a).get(
            f'/api/reports/models/?brand_id={self.brand_b.client_id}'
        )
        self.assertEqual(res_brand.status_code, status.HTTP_200_OK)
        b_data = res_brand.json()
        self.assertEqual(b_data['totals']['models'], 1)
        self.assertEqual(b_data['filtered_models'][0]['model_code'], 'M-LEG-SKIP')
        self.assertEqual(b_data['filtered_models'][0]['brand_name'], 'براند الصيف')

        # 4) Period filter: last 30d excludes M4 (60 days old)
        res_30d = self._client_for(self.user_a).get('/api/reports/models/?period=30d')
        self.assertEqual(res_30d.status_code, status.HTTP_200_OK)
        self.assertEqual(res_30d.json()['totals']['models'], 3)

        # 5) Bar drill-down: size_id=size_baby & gender=girls -> only M2
        res_drill = self._client_for(self.user_a).get(
            f'/api/reports/models/?size_id={self.size_baby.client_id}&gender=girls'
        )
        self.assertEqual(res_drill.status_code, status.HTTP_200_OK)
        drill_models = res_drill.json()['filtered_models']
        self.assertEqual(len(drill_models), 1)
        self.assertEqual(drill_models[0]['model_code'], 'M-CUS-PRT')
        self.assertEqual(drill_models[0]['brand_name'], 'براند النخبة')
        self.assertEqual(drill_models[0]['cut_pieces'], 200)
        self.assertEqual(drill_models[0]['client_id'], m2.client_id)

    # ------------------------------------------------------------------
    # TAB 2: Velocity Monitor Calculations across All Departments & Units
    # ------------------------------------------------------------------
    def test_tab2_velocity_cutting_sets_pieces_models_and_prev_delta(self):
        # 2-piece legacy outfit: 100 shirts + 100 pants = 200 pieces, 100 sets
        m_two = ModelItem.objects.create(
            model_code='V-CUT-2P',
            model_type='ولادي',
            factory=self.brand_a,
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
        )
        # 1-piece custom outfit with 1 group (2 sub-pieces cut together in 1 spread) = 60 pieces, 60 sets
        m_one = ModelItem.objects.create(
            model_code='V-CUT-1P',
            model_type='بناتي',
            factory=self.brand_b,
            routing_mode='custom',
            garment_composition='tshirt_only',
        )
        grp = ModelRoutingGroup.objects.create(model_item=m_one, name='تيشرت كامل')
        ModelRoutingPiece.objects.create(model_item=m_one, group=grp, name='صدر')
        ModelRoutingPiece.objects.create(model_item=m_one, group=grp, name='كم')

        # Today's cuts
        CuttingRecord.objects.create(
            model=m_two, part_type='shirt', cutter_name='خالد', pieces_count=100, is_sub_cut=False
        )
        CuttingRecord.objects.create(
            model=m_two, part_type='pants', cutter_name='خالد', pieces_count=100, is_sub_cut=False
        )
        # Sub-cut MUST be excluded
        CuttingRecord.objects.create(
            model=m_two, part_type='shirt', cutter_name='خالد', pieces_count=50, is_sub_cut=True
        )
        CuttingRecord.objects.create(
            model=m_one, routing_group=grp, part_type='تيشرت كامل', cutter_name='علي', pieces_count=60, is_sub_cut=False
        )

        # Previous period cut (yesterday) for delta verification on period='today'
        prev_cut = CuttingRecord.objects.create(
            model=m_two, part_type='shirt', cutter_name='خالد', pieces_count=100, is_sub_cut=False
        )
        yesterday_dt = timezone.now() - timedelta(days=1)
        CuttingRecord.objects.filter(pk=prev_cut.pk).update(created_at=yesterday_dt)

        # Pieces today: 100 + 100 + 60 = 260; previous day = 100 -> delta = +160.0%
        rep_pcs = get_velocity_monitor_report(department='cutting', unit='pieces', period='today')
        self.assertEqual(rep_pcs['summary']['total'], 260)
        self.assertEqual(rep_pcs['summary']['previous_period_total'], 100)
        self.assertEqual(rep_pcs['summary']['delta_percent'], 160.0)
        self.assertEqual(len(rep_pcs['breakdown']), 3)
        self.assertEqual(rep_pcs['series'][0]['key'], self.today.isoformat())
        self.assertEqual(rep_pcs['series'][0]['value'], 260)

        # Sets today: (100/2 + 100/2) + (60/1) = 160 sets; previous day = 50 sets -> delta = +220.0%
        rep_sets = get_velocity_monitor_report(department='cutting', unit='sets', period='today')
        self.assertEqual(rep_sets['summary']['total'], 160)
        self.assertEqual(rep_sets['summary']['previous_period_total'], 50)
        self.assertEqual(rep_sets['summary']['delta_percent'], 220.0)

        # Models today: 2 distinct models
        rep_mods = get_velocity_monitor_report(department='cutting', unit='models', period='today')
        self.assertEqual(rep_mods['summary']['total'], 2)

        # Brand filter (Brand B only -> m_one = 60 pieces, previous = 0 -> delta_percent is None!)
        rep_brand_b = get_velocity_monitor_report(
            department='cutting', unit='pieces', period='today', brand_id=self.brand_b.client_id
        )
        self.assertEqual(rep_brand_b['summary']['total'], 60)
        self.assertEqual(rep_brand_b['summary']['previous_period_total'], 0)
        self.assertIsNone(rep_brand_b['summary']['delta_percent'])

    def test_tab2_velocity_printing_multicycle_sewing_finishing_and_dozens(self):
        # 1) Custom model with 2-cycle printing on 'صدر' (100 pcs cycle 1 + 100 pcs cycle 2 -> 100 sets, zero double-count!)
        m_prt = ModelItem.objects.create(
            model_code='V-PRT-CYC',
            model_type='بناتي',
            routing_mode='custom',
            garment_composition='two_pieces',
        )
        grp_shirt = ModelRoutingGroup.objects.create(model_item=m_prt, name='تيشرت')
        grp_pants = ModelRoutingGroup.objects.create(model_item=m_prt, name='بنطلون')
        pc_front = ModelRoutingPiece.objects.create(model_item=m_prt, group=grp_shirt, name='صدر')
        ModelRoutingStep.objects.create(piece=pc_front, step_index=1, stage_key='printing', cycle_number=1)
        ModelRoutingStep.objects.create(piece=pc_front, step_index=2, stage_key='printing', cycle_number=2)

        PrintDispatch.objects.create(
            model=m_prt, print_house='مطبعة أ', routing_piece=pc_front, cycle_number=1,
            pieces_count=100, received_pieces=100, status='تم الاستلام', received_date=self.today,
        )
        PrintDispatch.objects.create(
            model=m_prt, print_house='مطبعة ب', routing_piece=pc_front, cycle_number=2,
            pieces_count=100, received_pieces=100, status='تم الاستلام', received_date=self.today,
        )

        rep_prt_sets = get_velocity_monitor_report(department='printing', unit='sets', period='7d')
        self.assertEqual(rep_prt_sets['summary']['total'], 100)
        rep_prt_pcs = get_velocity_monitor_report(department='printing', unit='pieces', period='7d')
        self.assertEqual(rep_prt_pcs['summary']['total'], 200)

        # 2) Sewing: 2 groups (shirt 100 + pants 100) -> 200 pieces, 100 sets
        SewingDispatch.objects.create(
            model=m_prt, routing_group=grp_shirt, workshop_name='ورشة النصر',
            pieces_count=100, received_pieces=100, status='تم الاستلام',
            expected_delivery_date=self.today, received_date=self.today,
        )
        SewingDispatch.objects.create(
            model=m_prt, routing_group=grp_pants, workshop_name='ورشة النصر',
            pieces_count=100, received_pieces=100, status='تم الاستلام',
            expected_delivery_date=self.today, received_date=self.today,
        )
        rep_sew_pcs = get_velocity_monitor_report(department='sewing', unit='pieces', period='7d')
        rep_sew_sets = get_velocity_monitor_report(department='sewing', unit='sets', period='7d')
        self.assertEqual(rep_sew_pcs['summary']['total'], 200)
        self.assertEqual(rep_sew_sets['summary']['total'], 100)

        # 3) Finishing: 2-piece legacy model with qc_shirt=80, qc_pants=80
        m_fin = ModelItem.objects.create(
            model_code='V-FIN-2P',
            model_type='ولادي',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            qc_shirt_pieces=80,
            qc_pants_pieces=80,
        )
        FinishingRecord.objects.create(
            model=m_fin, part_type='shirt', vendor_name='ورشة تشطيب 1',
            entry_date=self.today, actual_exit_date=self.today,
        )
        FinishingRecord.objects.create(
            model=m_fin, part_type='pants', vendor_name='ورشة تشطيب 1',
            entry_date=self.today, actual_exit_date=self.today,
        )
        rep_fin_pcs = get_velocity_monitor_report(department='finishing', unit='pieces', period='7d')
        rep_fin_sets = get_velocity_monitor_report(department='finishing', unit='sets', period='7d')
        self.assertEqual(rep_fin_pcs['summary']['total'], 160)
        self.assertEqual(rep_fin_sets['summary']['total'], 80)

        # 4) Dozens: 10 dozens packed (= 120 sets = 240 individual pieces for 2-piece model)
        # Also create a legacy AssemblyStageRecord(stage='dest') for the same model to verify ZERO double-counting!
        drun = DozenProductionRun.objects.create(model=m_fin, actual_pieces=120)
        DozenProductionLog.objects.create(run=drun, dozens_count=10, extra_pieces=0)
        AssemblyStageRecord.objects.create(
            model=m_fin, stage='dest', completed_pieces=120, actual_exit_date=self.today
        )

        rep_dzn = get_velocity_monitor_report(department='dozens', unit='dozens', period='7d')
        rep_dzn_sets = get_velocity_monitor_report(department='dozens', unit='sets', period='7d')
        rep_dzn_pcs = get_velocity_monitor_report(department='dozens', unit='pieces', period='7d')
        self.assertEqual(rep_dzn['summary']['total'], 10)
        self.assertEqual(rep_dzn_sets['summary']['total'], 120)
        self.assertEqual(rep_dzn_pcs['summary']['total'], 240)
        self.assertEqual(len(rep_dzn['breakdown']), 1)

    # ------------------------------------------------------------------
    # TAB 2: ReportVelocityMonitor CRUD (Regular Users + Sudo + Isolation)
    # ------------------------------------------------------------------
    def test_tab2_velocity_monitors_crud_regular_and_sudo_with_isolation(self):
        # Unauthenticated -> 401/403
        res_anon = APIClient().get('/api/reports/velocity-monitors/')
        self.assertIn(res_anon.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        # Denied user -> 403
        res_403 = self._client_for(self.denied_user).get('/api/reports/velocity-monitors/')
        self.assertEqual(res_403.status_code, status.HTTP_403_FORBIDDEN)

        # User A creates monitor with blank title -> auto-generated nicely
        client_a = self._client_for(self.user_a)
        res_create = client_a.post(
            '/api/reports/velocity-monitors/',
            {
                'department': 'sewing',
                'unit': 'sets',
                'period': 'this_month',
                'granularity': 'daily',
                'brand_id': self.brand_a.client_id,
            },
            format='json',
        )
        self.assertEqual(res_create.status_code, status.HTTP_201_CREATED)
        mon_a = res_create.json()
        self.assertIn('المكن', mon_a['title'])
        self.assertIn('بالطقم', mon_a['title'])
        self.assertIn('analytics', mon_a)

        # User A lists monitors -> sees 1
        res_list = client_a.get('/api/reports/velocity-monitors/')
        self.assertEqual(res_list.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_list.json()['monitors']), 1)

        # User B CANNOT see, patch, or delete User A's monitor
        client_b = self._client_for(self.user_b)
        self.assertEqual(len(client_b.get('/api/reports/velocity-monitors/').json()['monitors']), 0)
        self.assertEqual(
            client_b.patch(f"/api/reports/velocity-monitors/{mon_a['id']}/", {'title': 'Hack'}, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            client_b.delete(f"/api/reports/velocity-monitors/{mon_a['id']}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # User A edits own monitor
        res_patch = client_a.patch(
            f"/api/reports/velocity-monitors/{mon_a['id']}/",
            {'title': 'مراقبة المكن المخصصة', 'department': 'dozens', 'unit': 'dozens', 'period': '7d'},
            format='json',
        )
        self.assertEqual(res_patch.status_code, status.HTTP_200_OK)
        self.assertEqual(res_patch.json()['title'], 'مراقبة المكن المخصصة')
        self.assertEqual(res_patch.json()['unit'], 'dozens')

        # Sudo creates, updates, lists, deletes its own monitor under owner_key='sudo'
        client_sudo = self._client_for(self.sudo_user)
        res_sudo_create = client_sudo.post(
            '/api/reports/velocity-monitors/',
            {'department': 'cutting', 'unit': 'pieces', 'period': '30d', 'granularity': 'daily'},
            format='json',
        )
        self.assertEqual(res_sudo_create.status_code, status.HTTP_201_CREATED)
        sudo_mon_id = res_sudo_create.json()['id']
        self.assertEqual(ReportVelocityMonitor.objects.get(pk=sudo_mon_id).owner_key, 'sudo')
        self.assertEqual(len(client_sudo.get('/api/reports/velocity-monitors/').json()['monitors']), 1)

        # User A deletes own monitor & Sudo deletes own monitor
        self.assertEqual(client_a.delete(f"/api/reports/velocity-monitors/{mon_a['id']}/").status_code, status.HTTP_200_OK)
        self.assertEqual(client_sudo.delete(f"/api/reports/velocity-monitors/{sudo_mon_id}/").status_code, status.HTTP_200_OK)
        self.assertEqual(ReportVelocityMonitor.objects.count(), 0)

    # ------------------------------------------------------------------
    # TAB 4: Workshop Evaluations — Multi-Cycle Dynamic Routing, Arabic Search, Sort & Highlights
    # ------------------------------------------------------------------
    def test_tab4_workshop_evaluations_multicycle_sorting_and_highlights(self):
        m = ModelItem.objects.create(
            model_code='M-EVAL-DY',
            model_type='ولادي',
            routing_mode='custom',
        )
        pc = ModelRoutingPiece.objects.create(model_item=m, name='صدر')
        ws_a = Workshop.objects.create(name='مطبعة أحمد الفنية', workshop_type=['printing'])
        ws_b = Workshop.objects.create(name='مطبعة الأمل', workshop_type=['printing'])

        # Cycle 1 at PrintHouse A (on-time, 0 defects)
        PrintDispatch.objects.create(
            model=m, workshop=ws_a, print_house=ws_a.name,
            routing_piece=pc, cycle_number=1, pieces_count=100, received_pieces=100,
            status='تم الاستلام',
            expected_delivery_date=self.today,
            received_date=self.today,
        )
        QCRecord.objects.create(
            model=m, stage='after_print', routing_piece=pc, routing_step_index=2, cycle_number=1,
            color_name='أحمر', size='4', counted_pieces=100, defect_pieces=0, checked_by='فاحص',
        )

        # Cycle 2 at PrintHouse B (delayed by 2 days, 15 defects)
        PrintDispatch.objects.create(
            model=m, workshop=ws_b, print_house=ws_b.name,
            routing_piece=pc, cycle_number=2, pieces_count=100, received_pieces=95,
            status='تم الاستلام',
            expected_delivery_date=self.today - timedelta(days=2),
            received_date=self.today,
        )
        QCRecord.objects.create(
            model=m, stage='after_print', routing_piece=pc, routing_step_index=4, cycle_number=2,
            color_name='أحمر', size='4', counted_pieces=85, defect_pieces=15, checked_by='فاحص',
        )

        # Evaluations
        WorkshopEvaluation.objects.create(
            model=m, workshop=ws_a, workshop_name=ws_a.name, stage='printing',
            delivery_timeliness=5, work_quality=5, finishing_quality=5,
            criteria_scores={'print_quality': 5, 'color_accuracy': 5, 'placement_accuracy': 5, 'delivery_timeliness': 5},
        )
        WorkshopEvaluation.objects.create(
            model=m, workshop=ws_b, workshop_name=ws_b.name, stage='printing',
            delivery_timeliness=2, work_quality=3, finishing_quality=3,
            criteria_scores={'print_quality': 3, 'color_accuracy': 3, 'placement_accuracy': 3, 'delivery_timeliness': 2},
        )

        rep = get_workshop_evaluations_report(category='printing', sort='rating')
        by_name = {w['workshop_name']: w for w in rep['workshops']}

        # Multi-cycle QC attribution MUST NOT contaminate ws_a with ws_b's cycle 2 defects!
        self.assertEqual(by_name['مطبعة أحمد الفنية']['defect_pieces'], 0)
        self.assertEqual(by_name['مطبعة أحمد الفنية']['delay_percent'], 0.0)
        self.assertEqual(by_name['مطبعة الأمل']['defect_pieces'], 15)
        self.assertEqual(by_name['مطبعة الأمل']['shortage_pieces'], 5)
        self.assertEqual(by_name['مطبعة الأمل']['delay_percent'], 100.0)

        # Executive Highlights
        self.assertEqual(rep['summary']['top_workshop'], 'مطبعة أحمد الفنية')
        self.assertEqual(rep['summary']['worst_delayed_workshop'], 'مطبعة الأمل')
        self.assertEqual(rep['summary']['worst_delayed_percent'], 100.0)

        # Arabic-normalized search ('احمد' without hamza matches 'مطبعة أحمد الفنية')
        rep_search = get_workshop_evaluations_report(category='all', search='احمد')
        self.assertEqual(len(rep_search['workshops']), 1)
        self.assertEqual(rep_search['workshops'][0]['workshop_name'], 'مطبعة أحمد الفنية')

        # Sort by least_delay / least_shortage via API
        res_api = self._client_for(self.user_a).get('/api/reports/workshop-evaluations/?sort=least_shortage')
        self.assertEqual(res_api.status_code, status.HTTP_200_OK)
        ws_list = res_api.json()['workshops']
        self.assertEqual(ws_list[0]['workshop_name'], 'مطبعة أحمد الفنية')

    # ------------------------------------------------------------------
    # TAB 3: Materials Data Integrity (Fabric & Accessory Transactions for Frontend Sorting)
    # ------------------------------------------------------------------
    def test_tab3_materials_transactions_endpoints_for_reports(self):
        fab = Fabric.objects.create(name='قطن ميلتون', unit='كجم')
        color_girls = FabricColor.objects.create(
            fabric=fab, color_code='C-10', color_name='وردي', quantity=5.0
        )
        m_girls = ModelItem.objects.create(model_code='M-G-01', model_type='بناتي')
        FabricTransaction.objects.create(
            fabric=fab, color=color_girls, operation='deduct', amount=40.0,
            model=m_girls, model_code_ref=m_girls.model_code,
        )
        acc_type = AccessoryType.objects.create(name='سوست')
        Accessory.objects.create(
            type_id_ref=acc_type.client_id or str(acc_type.id),
            type_name=acc_type.name,
            code='ZIP-1',
            name='سوستة معدن',
            current_stock=3,
            min_threshold=10,
        )

        client = self._client_for(self.sudo_user)
        res_f = client.get('/api/fabric-transactions/')
        res_a = client.get('/api/accessories/')
        self.assertEqual(res_f.status_code, status.HTTP_200_OK)
        self.assertEqual(res_a.status_code, status.HTTP_200_OK)
        self.assertTrue(len(res_f.json()) >= 1)
        self.assertTrue(any(a['code'] == 'ZIP-1' for a in res_a.json()))
