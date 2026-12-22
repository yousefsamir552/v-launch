from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .cache_version import get_cache_version, reset_cache_versions
from .models import (
    AppNotification,
    AssemblyDailyProductionEntry,
    AssemblyStageRecord,
    AuditLog,
    CuttingRecord,
    CuttingSpreadLayer,
    DelegatedTask,
    FinishingDailyProductionEntry,
    FinishingRecord,
    HRAttendanceSettings,
    HREmployee,
    HRJobTitle,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelTimeline,
    QCRecord,
    Role,
    SewingDispatch,
    SizeDef,
    UserProfile,
    Workshop,
    WorkshopEvaluation,
)
from .models_auth import can_receive_notification
from .services_schema_seed import generate_finishing_missing_log_notifications


class IroningPackagingAndWorkerQtyTests(TestCase):
    def setUp(self):
        reset_cache_versions()
        self.today = timezone.localdate()
        self.yesterday = self.today - timedelta(days=1)
        self.two_days_ago = self.today - timedelta(days=2)

        # Ensure yesterday is NOT the weekly off day
        weekday_names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
        non_yesterday_off = weekday_names[(self.yesterday.weekday() + 3) % 7]
        hr_settings = HRAttendanceSettings.get_solo()
        hr_settings.weekly_off_day = non_yesterday_off
        hr_settings.save()

        self.role_editor = Role.objects.create(
            name='Assembly Full Editor',
            permissions_json={
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
            },
            notification_permissions={
                'notif_daily_production_log': True,
            },
        )
        self.role_no_notif = Role.objects.create(
            name='Assembly No Daily Notif',
            permissions_json={
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
            },
            notification_permissions={
                'notif_daily_production_log': False,
            },
        )

        self.editor = UserProfile.objects.create(
            username='asm_editor_p3',
            real_name='مسؤول مكواة وتغليف',
            role=self.role_editor,
            auth_token='tok-p3-editor',
            is_active=True,
        )
        self.muted_user = UserProfile.objects.create(
            username='asm_muted_p3',
            real_name='مستخدم بدون إشعار إنتاج',
            role=self.role_no_notif,
            auth_token='tok-p3-muted',
            is_active=True,
        )

        # Size category with 4 sizes ("2, 4, 6, 8")
        self.size_def = SizeDef.objects.create(
            name='مقاسات أطفال',
            values='2, 4, 6, 8',
        )

        # Operational HR employees across ironing, packaging, finishing, accounting
        self.job_ironing = HRJobTitle.objects.create(title='عامل مكواة', department='ironing')
        self.job_packaging = HRJobTitle.objects.create(title='عامل تغليف', department='packaging')
        self.job_crew = HRJobTitle.objects.create(title='عامل تشغيل', department='crow')
        self.job_admin = HRJobTitle.objects.create(title='محاسب', department='accounting')

        self.emp_iron = HREmployee.objects.create(
            employee_code='IRN-01',
            name='سيد مكواة',
            job=self.job_ironing,
            monthly_salary=9000.0,
            national_id='29905051234567',
            is_active=True,
        )
        self.emp_pack = HREmployee.objects.create(
            employee_code='PCK-01',
            name='هاني تغليف',
            job=self.job_packaging,
            monthly_salary=8200.0,
            national_id='29806061234567',
            is_active=True,
        )
        self.emp_crew = HREmployee.objects.create(
            employee_code='CRW-01',
            name='عماد تشغيل',
            job=self.job_crew,
            monthly_salary=6500.0,
            is_active=True,
        )
        self.emp_admin = HREmployee.objects.create(
            employee_code='ADM-01',
            name='طارق محاسب',
            job=self.job_admin,
            monthly_salary=14000.0,
            is_active=True,
        )

        # Multi-part legacy model with CuttingRecord color layers for exact matrix verification:
        # Sizes: 2, 4, 6, 8 (4 sizes, ratio 1 each)
        # Layers: أحمر = 40 layers -> 40 per size (160 total); كحلي = 25 layers -> 25 per size (100 total)
        # Total cut = 260
        self.model = ModelItem.objects.create(
            model_code='P3-SET-101',
            model_type='طقم أولادي',
            size_category_id=self.size_def.client_id,
            status='في التشطيب',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'finishing', 'pants': 'finishing'},
            cut_shirt_pieces=260,
            cut_pants_pieces=260,
            qc_shirt_pieces=260,
            qc_pants_pieces=260,
            total_cut_pieces=260,
            sewing_shirt_workshop='ورشة مكن الأمل',
            sewing_pants_workshop='ورشة مكن النور',
        )
        cut_shirt = CuttingRecord.objects.create(
            model=self.model,
            spread_number=1,
            part_type='shirt',
            spreader_name='فراش 1',
            cutter_name='مقصدار 1',
            pieces_per_layer=4,
            layers_count=65,
            pieces_count=260,
        )
        CuttingSpreadLayer.objects.create(
            spread=cut_shirt, color_name='أحمر', layers_count=40, pieces_count=160
        )
        CuttingSpreadLayer.objects.create(
            spread=cut_shirt, color_name='كحلي', layers_count=25, pieces_count=100
        )
        cut_pants = CuttingRecord.objects.create(
            model=self.model,
            spread_number=2,
            part_type='pants',
            spreader_name='فراش 1',
            cutter_name='مقصدار 1',
            pieces_per_layer=4,
            layers_count=65,
            pieces_count=260,
        )
        CuttingSpreadLayer.objects.create(
            spread=cut_pants, color_name='أحمر', layers_count=40, pieces_count=160
        )
        CuttingSpreadLayer.objects.create(
            spread=cut_pants, color_name='كحلي', layers_count=25, pieces_count=100
        )

    def _client_for(self, profile: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return c

    # ------------------------------------------------------------------
    # 1. Color x Size Matrix Auto-Quantity & Manual Override (Finishing + Assembly)
    # ------------------------------------------------------------------
    def test_auto_quantity_from_color_size_matrix_and_manual_override(self):
        c = self._client_for(self.editor)

        # A) Finishing record daily logs: auto-calculated from CuttingRecord layers x sizes
        fin_rec = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            piece_label='تيشرت',
            vendor_name='ورشة تشطيب 1',
            pieces_count=260,
            entry_date=self.two_days_ago,
        )
        get_resp = c.get(f'/api/finishing-records/{fin_rec.client_id}/daily-logs/')
        self.assertEqual(get_resp.status_code, status.HTTP_200_OK, get_resp.data)
        matrix = get_resp.data['color_size_matrix']
        self.assertEqual(matrix['cells']['أحمر']['2'], 40)
        self.assertEqual(matrix['cells']['كحلي']['4'], 25)
        self.assertEqual(matrix['color_totals']['أحمر'], 160)
        self.assertEqual(matrix['size_totals']['2'], 65)
        self.assertEqual(matrix['batch_total'], 260)

        # Save 4 rows:
        # 1) Specific color + size (auto -> 40)
        # 2) Specific color + كل المقاسات (auto -> 160)
        # 3) كل الألوان + specific size (auto -> 65)
        # 4) Manual override (is_quantity_manual=True -> 17 instead of 25)
        put_resp = c.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {
                'work_date': self.yesterday.isoformat(),
                'entries': [
                    {
                        'worker_name': 'عامل 1',
                        'color_name': 'أحمر',
                        'size_name': '2',
                        'is_quantity_manual': False,
                        'stage_task': 'قص فتلة',
                    },
                    {
                        'worker_name': 'عامل 2',
                        'color_name': 'أحمر',
                        'size_name': 'كل المقاسات',
                        'is_quantity_manual': False,
                        'stage_task': 'تنظيف',
                    },
                    {
                        'worker_name': 'عامل 3',
                        'color_name': 'كل الألوان',
                        'size_name': '2',
                        'is_quantity_manual': False,
                        'stage_task': 'زراير',
                    },
                    {
                        'worker_name': 'عامل 4',
                        'color_name': 'كحلي',
                        'size_name': '4',
                        'quantity': 17,
                        'is_quantity_manual': True,
                        'stage_task': 'عراوي',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(put_resp.status_code, status.HTTP_200_OK, put_resp.data)
        saved_entries = put_resp.data['entries']
        self.assertEqual([e['quantity'] for e in saved_entries], [40, 160, 65, 17])
        self.assertEqual([e['is_quantity_manual'] for e in saved_entries], [False, False, False, True])

        # Verify persisted rows in DB
        db_rows = list(
            FinishingDailyProductionEntry.objects.filter(finishing_record=fin_rec).order_by('sort_order')
        )
        self.assertEqual([r.quantity for r in db_rows], [40, 160, 65, 17])

        # B) Priority 1: QCRecord cells override CuttingRecord when available!
        QCRecord.objects.create(
            model=self.model,
            stage='after_sewing',
            part_type='shirt',
            color_name='أحمر',
            size='2',
            counted_pieces=36,
            checked_by='فاحص 1',
        )
        QCRecord.objects.create(
            model=self.model,
            stage='after_sewing',
            part_type='shirt',
            color_name='أحمر',
            size='4',
            counted_pieces=36,
            checked_by='فاحص 1',
        )
        QCRecord.objects.create(
            model=self.model,
            stage='after_sewing',
            part_type='shirt',
            color_name='كحلي',
            size='2',
            counted_pieces=24,
            checked_by='فاحص 1',
        )

        # C) AssemblyDailyProductionEntry (Ironing) uses QC priority + supports manual override
        iron_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='ironing',
            part_type='shirt',
            piece_label='تيشرت',
            vendor_name='مكواة داخلية بالمصنع',
            pieces_count=240,
            entry_date=self.two_days_ago,
        )
        asm_get = c.get(f'/api/assembly-records/{iron_rec.client_id}/daily-logs/')
        self.assertEqual(asm_get.status_code, status.HTTP_200_OK, asm_get.data)
        asm_matrix = asm_get.data['color_size_matrix']
        self.assertEqual(asm_matrix['cells']['أحمر']['2'], 36)
        self.assertEqual(asm_matrix['color_totals']['أحمر'], 72)

        asm_put = c.put(
            f'/api/assembly-records/{iron_rec.client_id}/daily-logs/',
            {
                'work_date': self.yesterday.isoformat(),
                'entries': [
                    {
                        'employee_id': self.emp_iron.pk,
                        'worker_name': self.emp_iron.name,
                        'color_name': 'أحمر',
                        'size_name': '2',
                        'is_quantity_manual': False,
                        'stage_task': 'كي بخار',
                    },
                    {
                        'worker_name': 'عامل خارجي',
                        'color_name': 'كحلي',
                        'size_name': '2',
                        'quantity': 12,
                        'is_quantity_manual': True,
                        'stage_task': 'فرد ياقة',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(asm_put.status_code, status.HTTP_200_OK, asm_put.data)
        self.assertEqual([e['quantity'] for e in asm_put.data['entries']], [36, 12])
        self.assertEqual([e['is_quantity_manual'] for e in asm_put.data['entries']], [False, True])
        self.assertEqual(AssemblyDailyProductionEntry.objects.filter(assembly_record=iron_rec).count(), 2)

    # ------------------------------------------------------------------
    # 2. Per-Piece Ironing Dispatch & Receipt -> Converged Packaging
    # ------------------------------------------------------------------
    def test_per_piece_ironing_advances_only_targeted_part_and_converges_at_packaging(self):
        c = self._client_for(self.editor)
        # Put shirt in ironing while pants stays in finishing
        self.model.part_stages = {'shirt': 'ironing', 'pants': 'finishing'}
        self.model.save(update_fields=['part_stages'])

        # Start ironing for shirt ONLY
        r_start_shirt = c.post(
            f'/api/models/{self.model.client_id}/start_ironing/',
            {
                'part_type': 'shirt',
                'piece_label': 'تيشرت',
                'pieces_count': 258,
                'vendor_name': 'مكواة داخلية بالمصنع',
                'entry_date': self.two_days_ago.isoformat(),
                'daily_log_reminder_enabled': True,
            },
            format='json',
        )
        self.assertEqual(r_start_shirt.status_code, status.HTTP_201_CREATED, r_start_shirt.data)
        shirt_iron_id = r_start_shirt.data['assemblyStageRecords'][0]['id']
        self.model.refresh_from_db()
        self.assertEqual(self.model.part_stages['shirt'], 'ironing')
        self.assertEqual(self.model.part_stages['pants'], 'finishing')

        # Complete/Receive ironing for shirt -> shirt moves to packaging, pants MUST stay in finishing!
        r_rec_shirt = c.post(
            f'/api/models/{self.model.client_id}/receive_ironing/',
            {
                'record_id': shirt_iron_id,
                'actual_exit_date': self.today.isoformat(),
                'notes': 'تم كي التيشرت',
            },
            format='json',
        )
        self.assertEqual(r_rec_shirt.status_code, status.HTTP_200_OK, r_rec_shirt.data)
        self.model.refresh_from_db()
        self.assertEqual(self.model.part_stages['shirt'], 'packaging')
        self.assertEqual(self.model.part_stages['pants'], 'finishing')
        self.assertNotEqual(self.model.status, 'في التعبئة والتغليف')

        # Now advance pants to ironing, start ironing for pants (testing NO unique(model, stage) collision!)
        self.model.part_stages['pants'] = 'ironing'
        self.model.save(update_fields=['part_stages'])
        r_start_pants = c.post(
            f'/api/models/{self.model.client_id}/start_ironing/',
            {
                'part_type': 'pants',
                'piece_label': 'بنطلون',
                'pieces_count': 255,
                'vendor_name': 'مكواة خارجية',
                'entry_date': self.yesterday.isoformat(),
            },
            format='json',
        )
        self.assertEqual(r_start_pants.status_code, status.HTTP_201_CREATED, r_start_pants.data)
        pants_iron_id = r_start_pants.data['assemblyStageRecords'][0]['id']
        self.assertNotEqual(shirt_iron_id, pants_iron_id)
        self.assertEqual(
            AssemblyStageRecord.objects.filter(model=self.model, stage='ironing').count(),
            2,
        )

        # Complete ironing for pants -> NOW both parts are at packaging & model status converges!
        r_rec_pants = c.post(
            f'/api/models/{self.model.client_id}/receive_ironing/',
            {
                'record_id': pants_iron_id,
                'actual_exit_date': self.today.isoformat(),
            },
            format='json',
        )
        self.assertEqual(r_rec_pants.status_code, status.HTTP_200_OK, r_rec_pants.data)
        self.model.refresh_from_db()
        self.assertEqual(self.model.part_stages['shirt'], 'packaging')
        self.assertEqual(self.model.part_stages['pants'], 'packaging')
        self.assertEqual(self.model.status, 'في التعبئة والتغليف')

    # ------------------------------------------------------------------
    # 3. Skip Finishing & Skip Ironing (Legacy + Custom Routing + Open Guard + Stage Gate 409)
    # ------------------------------------------------------------------
    def test_skip_finishing_and_skip_ironing_legacy_custom_and_stage_gate(self):
        c = self._client_for(self.editor)

        # A) Legacy model: open FinishingRecord blocks skip_finishing with 400
        open_fin = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            piece_label='تيشرت',
            vendor_name='ورشة مفتوحة',
            entry_date=self.yesterday,
        )
        r_open_fin = c.post(
            f'/api/models/{self.model.client_id}/skip_finishing/',
            {'part_type': 'shirt', 'reason': 'تخطي غير مسموح'},
            format='json',
        )
        self.assertEqual(r_open_fin.status_code, status.HTTP_400_BAD_REQUEST)
        open_fin.delete()

        # B) Stage-gate blocker at ironing returns HTTP 409 on skip_finishing
        blocker_ironing = DelegatedTask.objects.create(
            title='مراجعة عينة قبل المكواة',
            linked_model=self.model,
            blocks_model_progression=True,
            blocked_stage_code='ironing',
            status='open',
        )
        r_blocked_fin = c.post(
            f'/api/models/{self.model.client_id}/skip_finishing/',
            {'part_type': 'shirt', 'reason': 'محاولة تخطي مع بوابة موقوفة'},
            format='json',
        )
        self.assertEqual(r_blocked_fin.status_code, status.HTTP_409_CONFLICT, r_blocked_fin.data)
        blocker_ironing.status = 'completed'
        blocker_ironing.save(update_fields=['status'])

        # C) Legacy skip_finishing succeeds for shirt ONLY (pants remains finishing)
        r_skip_fin = c.post(
            f'/api/models/{self.model.client_id}/skip_finishing/',
            {'part_type': 'shirt', 'piece_label': 'تيشرت', 'reason': 'تم التشطيب داخل المكن'},
            format='json',
        )
        self.assertEqual(r_skip_fin.status_code, status.HTTP_200_OK, r_skip_fin.data)
        self.model.refresh_from_db()
        self.assertEqual(self.model.part_stages['shirt'], 'ironing')
        self.assertEqual(self.model.part_stages['pants'], 'finishing')
        self.assertTrue(
            ModelTimeline.objects.filter(model=self.model, title__icontains='تخطي التشطيب').exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(details__icontains='تخطي مرحلة التشطيب').exists()
        )

        # D) Open Ironing record blocks skip_ironing with 400
        open_iron = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='ironing',
            part_type='shirt',
            piece_label='تيشرت',
            vendor_name='مكواة جارية',
            entry_date=self.yesterday,
        )
        r_open_iron = c.post(
            f'/api/models/{self.model.client_id}/skip_ironing/',
            {'part_type': 'shirt'},
            format='json',
        )
        self.assertEqual(r_open_iron.status_code, status.HTTP_400_BAD_REQUEST)
        open_iron.delete()

        # E) Stage-gate blocker at packaging returns HTTP 409 on skip_ironing
        blocker_pack = DelegatedTask.objects.create(
            title='تجهيز الكروت قبل التعبئة',
            linked_model=self.model,
            blocks_model_progression=True,
            blocked_stage_code='packaging',
            status='in_progress',
        )
        r_blocked_iron = c.post(
            f'/api/models/{self.model.client_id}/skip_ironing/',
            {'part_type': 'shirt'},
            format='json',
        )
        self.assertEqual(r_blocked_iron.status_code, status.HTTP_409_CONFLICT, r_blocked_iron.data)
        blocker_pack.status = 'completed'
        blocker_pack.save(update_fields=['status'])

        # F) Legacy skip_ironing succeeds for shirt ONLY -> shirt becomes packaging, pants still finishing
        r_skip_iron = c.post(
            f'/api/models/{self.model.client_id}/skip_ironing/',
            {'part_type': 'shirt', 'piece_label': 'تيشرت', 'reason': 'خامة لا تحتاج مكواة'},
            format='json',
        )
        self.assertEqual(r_skip_iron.status_code, status.HTTP_200_OK, r_skip_iron.data)
        self.model.refresh_from_db()
        self.assertEqual(self.model.part_stages['shirt'], 'packaging')
        self.assertEqual(self.model.part_stages['pants'], 'finishing')
        self.assertTrue(
            ModelTimeline.objects.filter(model=self.model, title__icontains='تخطي المكواة').exists()
        )

        # G) Custom Routing model: skip_finishing then skip_ironing on grp_top ONLY (grp_bot untouched!)
        custom_model = ModelItem.objects.create(
            model_code='P3-CUST-202',
            model_type='طقم مخصص',
            status='في التشطيب',
            routing_mode='custom',
            total_cut_pieces=120,
        )
        grp_top = ModelRoutingGroup.objects.create(
            model_item=custom_model, name='توب أمامي', garment_type='shirt', sort_order=1
        )
        grp_bot = ModelRoutingGroup.objects.create(
            model_item=custom_model, name='شورت', garment_type='pants', sort_order=2
        )
        p_top = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=grp_top, name='صدر', current_step_index=1
        )
        p_bot = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=grp_bot, name='شورت', current_step_index=1
        )
        for piece in (p_top, p_bot):
            ModelRoutingStep.objects.create(piece=piece, step_index=1, stage_key='finishing', label='تشطيب')
            ModelRoutingStep.objects.create(piece=piece, step_index=2, stage_key='ironing', label='مكواة')
            ModelRoutingStep.objects.create(piece=piece, step_index=3, stage_key='packaging', label='تعبئة وتغليف')

        r_c_fin = c.post(
            f'/api/models/{custom_model.client_id}/skip_finishing/',
            {'routing_group_id': grp_top.pk, 'reason': 'تخطي تشطيب المجموعة 1'},
            format='json',
        )
        self.assertEqual(r_c_fin.status_code, status.HTTP_200_OK, r_c_fin.data)
        p_top.refresh_from_db()
        p_bot.refresh_from_db()
        self.assertEqual(p_top.current_step_index, 2)  # ironing
        self.assertEqual(p_bot.current_step_index, 1)  # still finishing

        r_c_iron = c.post(
            f'/api/models/{custom_model.client_id}/skip_ironing/',
            {'routing_group_id': grp_top.pk, 'reason': 'تخطي مكواة المجموعة 1'},
            format='json',
        )
        self.assertEqual(r_c_iron.status_code, status.HTTP_200_OK, r_c_iron.data)
        p_top.refresh_from_db()
        p_bot.refresh_from_db()
        self.assertEqual(p_top.current_step_index, 3)  # packaging
        self.assertEqual(p_bot.current_step_index, 1)  # still finishing

    # ------------------------------------------------------------------
    # 4. Assembly Daily Logs & Bell Toggle Cache Protection + Missing-Yesterday Reminders
    # ------------------------------------------------------------------
    def test_assembly_daily_logs_cache_protection_workers_and_reminders(self):
        c = self._client_for(self.editor)

        # Workers endpoint prioritizes requested stage department and excludes PII / non-operational
        w_iron = c.get('/api/assembly-records/workers/?stage=ironing')
        self.assertEqual(w_iron.status_code, status.HTTP_200_OK)
        iron_list = w_iron.data['workers'] if isinstance(w_iron.data, dict) else w_iron.data
        names_iron = [w['name'] for w in iron_list]
        self.assertEqual(names_iron[0], self.emp_iron.name)
        self.assertNotIn(self.emp_admin.name, names_iron)
        for w in iron_list:
            self.assertNotIn('monthly_salary', w)
            self.assertNotIn('national_id', w)

        w_pack = c.get('/api/assembly-records/workers/?stage=packing')
        self.assertEqual(w_pack.status_code, status.HTTP_200_OK)
        pack_list = w_pack.data['workers'] if isinstance(w_pack.data, dict) else w_pack.data
        self.assertEqual(pack_list[0]['name'], self.emp_pack.name)

        # Create active ironing & packaging records started 2 days ago
        iron_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='ironing',
            part_type='shirt',
            piece_label='تيشرت',
            vendor_name='مكواة داخلية بالمصنع',
            pieces_count=260,
            entry_date=self.two_days_ago,
            daily_log_reminder_enabled=True,
        )
        pack_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='packaging',
            part_type='',
            piece_label='طقم كامل',
            vendor_name='تعبئة وتغليف داخلي بالمصنع',
            pieces_count=260,
            entry_date=self.two_days_ago,
            daily_log_reminder_enabled=True,
        )

        # Capture cache versions before PUT daily-logs and POST toggle-reminder
        state_v_before = get_cache_version('state')
        notif_v_before = get_cache_version('notifications')

        r_put = c.put(
            f'/api/assembly-records/{iron_rec.client_id}/daily-logs/',
            {
                'work_date': self.yesterday.isoformat(),
                'entries': [
                    {
                        'employee_id': self.emp_iron.pk,
                        'worker_name': self.emp_iron.name,
                        'color_name': 'أحمر',
                        'size_name': '2',
                        'is_quantity_manual': False,
                        'stage_task': 'كي بخار',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(r_put.status_code, status.HTTP_200_OK)
        self.assertEqual(get_cache_version('state'), state_v_before)
        self.assertGreater(
            int(get_cache_version('notifications').split(':')[0]),
            int(notif_v_before.split(':')[0]),
        )

        notif_v_mid = get_cache_version('notifications')
        r_bell = c.post(
            f'/api/assembly-records/{pack_rec.client_id}/toggle-reminder/',
            {'enabled': False},
            format='json',
        )
        self.assertEqual(r_bell.status_code, status.HTTP_200_OK)
        self.assertFalse(r_bell.data['daily_log_reminder_enabled'])
        self.assertEqual(get_cache_version('state'), state_v_before)
        self.assertGreater(
            int(get_cache_version('notifications').split(':')[0]),
            int(notif_v_mid.split(':')[0]),
        )

        # Missing-yesterday reminder check:
        # - iron_rec has logs for yesterday -> NO reminder
        # - pack_rec has daily_log_reminder_enabled=False -> NO reminder
        AppNotification.objects.all().delete()
        created_zero = generate_finishing_missing_log_notifications()
        self.assertEqual(len(created_zero), 0)

        # Re-enable pack_rec reminder (still 0 logs for yesterday) -> creates 1 reminder!
        pack_rec.daily_log_reminder_enabled = True
        pack_rec.save(update_fields=['daily_log_reminder_enabled'])
        created_one = generate_finishing_missing_log_notifications()
        self.assertEqual(len(created_one), 1)
        notif = created_one[0]
        self.assertEqual(
            notif['notification_key'],
            f'assembly-missing-log-{pack_rec.client_id}-{self.yesterday.isoformat()}',
        )
        self.assertEqual(notif['notification_channel'], 'notif_daily_production_log')
        self.assertIn('التعبئة والتغليف', notif['title'])

        # End-to-end /api/notifications/ permission gating check:
        self.assertTrue(can_receive_notification(self.editor, 'notif_daily_production_log'))
        self.assertFalse(can_receive_notification(self.muted_user, 'notif_daily_production_log'))
        r_notif_ed = c.get('/api/notifications/')
        self.assertEqual(r_notif_ed.status_code, status.HTTP_200_OK)
        ed_keys = [n.get('id') for n in (r_notif_ed.data.get('notifications') or [])]
        self.assertIn(notif['notification_key'], ed_keys)

        c_muted = self._client_for(self.muted_user)
        r_notif_muted = c_muted.get('/api/notifications/')
        self.assertEqual(r_notif_muted.status_code, status.HTTP_200_OK)
        muted_keys = [n.get('id') for n in (r_notif_muted.data.get('notifications') or [])]
        self.assertNotIn(notif['notification_key'], muted_keys)

    # ------------------------------------------------------------------
    # 5. WorkshopEvaluation supports stage='ironing', 'packing', and normalizes 'packaging'
    # ------------------------------------------------------------------
    def test_workshop_evaluation_for_ironing_and_packing(self):
        c = self._client_for(self.editor)
        ws_iron = Workshop.objects.create(name='ورشة مكواة السلام', workshop_type=['ironing'])
        ws_pack = Workshop.objects.create(name='ورشة تغليف السلام', workshop_type=['packaging'])

        iron_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='ironing',
            part_type='shirt',
            vendor_name=ws_iron.name,
            entry_date=self.two_days_ago,
            actual_exit_date=self.today,
        )
        pack_rec = AssemblyStageRecord.objects.create(
            model=self.model,
            stage='packaging',
            vendor_name=ws_pack.name,
            entry_date=self.two_days_ago,
            actual_exit_date=self.today,
        )

        # Create evaluation for ironing
        r_ev_iron = c.post(
            '/api/workshop-evaluations/',
            {
                'workshop_id': ws_iron.client_id,
                'workshop_name': ws_iron.name,
                'stage': 'ironing',
                'model_id': self.model.client_id,
                'assembly_stage_record_id': iron_rec.client_id,
                'ratings': {
                    'pressing_quality': 5,
                    'steam_finish': 4,
                    'deadline_commitment': 5,
                    'organization': 4,
                },
                'notes': 'مكواة ممتازة',
            },
            format='json',
        )
        self.assertEqual(r_ev_iron.status_code, status.HTTP_201_CREATED, r_ev_iron.data)
        self.assertEqual(r_ev_iron.data['stage'], 'ironing')
        self.assertEqual(r_ev_iron.data['assembly_stage_record_id'], iron_rec.client_id)

        # Create evaluation using 'packaging' alias -> normalized cleanly to 'packing'
        r_ev_pack = c.post(
            '/api/workshop-evaluations/',
            {
                'workshop_id': ws_pack.client_id,
                'workshop_name': ws_pack.name,
                'stage': 'packaging',
                'model_id': self.model.client_id,
                'assembly_stage_record_id': pack_rec.client_id,
                'ratings': {
                    'folding_presentation': 5,
                    'labeling_accuracy': 5,
                    'deadline_commitment': 4,
                    'organization': 5,
                },
                'notes': 'تعبئة وتغليف مرتب جداً',
            },
            format='json',
        )
        self.assertEqual(r_ev_pack.status_code, status.HTTP_201_CREATED, r_ev_pack.data)
        self.assertEqual(r_ev_pack.data['stage'], 'packing')
        self.assertEqual(r_ev_pack.data['assembly_stage_record_id'], pack_rec.client_id)
        self.assertEqual(WorkshopEvaluation.objects.filter(model=self.model).count(), 2)
