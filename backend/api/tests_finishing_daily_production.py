from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .cache_version import get_cache_version, reset_cache_versions
from .models import (
    AuditLog,
    FinishingDailyProductionEntry,
    FinishingRecord,
    HRAttendanceSettings,
    HREmployee,
    HRJobTitle,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    Role,
    SewingDispatch,
    UserProfile,
)


class FinishingDailyProductionTests(TestCase):
    def setUp(self):
        reset_cache_versions()
        self.today = timezone.localdate()
        self.yesterday = self.today - timedelta(days=1)
        self.two_days_ago = self.today - timedelta(days=2)

        # Ensure yesterday is NOT the weekly off day by setting weekly_off_day to a different weekday.
        weekday_names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
        non_yesterday_off = weekday_names[(self.yesterday.weekday() + 3) % 7]
        hr_settings = HRAttendanceSettings.get_solo()
        hr_settings.weekly_off_day = non_yesterday_off
        hr_settings.save()

        self.role_view_only = Role.objects.create(
            name='Finishing Viewer',
            permissions_json={
                'assembly_packaging_view': True,
                'assembly_packaging_edit': False,
            },
        )
        self.role_editor = Role.objects.create(
            name='Finishing Editor',
            permissions_json={
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
            },
        )
        self.role_no_perm = Role.objects.create(
            name='Cutting Only',
            permissions_json={
                'cutting_view': True,
            },
        )

        self.viewer = UserProfile.objects.create(
            username='fin_viewer',
            real_name='مشاهد تشطيب',
            role=self.role_view_only,
            auth_token='tok-fin-viewer',
            is_active=True,
        )
        self.editor = UserProfile.objects.create(
            username='fin_editor',
            real_name='مسؤول تشطيب',
            role=self.role_editor,
            auth_token='tok-fin-editor',
            is_active=True,
        )
        self.other_user = UserProfile.objects.create(
            username='fin_other',
            real_name='مستخدم آخر',
            role=self.role_no_perm,
            auth_token='tok-fin-other',
            is_active=True,
        )
        self.sudo_user, _ = UserProfile.objects.get_or_create(
            username='sudo',
            defaults={
                'real_name': 'مدير النظام',
                'is_sudo': True,
                'is_active': True,
            },
        )
        self.sudo_user.is_sudo = True
        self.sudo_user.is_active = True
        self.sudo_user.auth_token = 'tok-fin-sudo'
        self.sudo_user.save(update_fields=['is_sudo', 'is_active', 'auth_token'])

        # Operational & non-operational HR employees
        self.job_finishing = HRJobTitle.objects.create(title='عامل تشطيب', department='finishing')
        self.job_crew = HRJobTitle.objects.create(title='عامل تشغيل خط', department='crow')
        self.job_sewing = HRJobTitle.objects.create(title='صنايعي مكن', department='sewing')
        self.job_admin = HRJobTitle.objects.create(title='مدير مالي', department='accounting')

        self.emp_fin = HREmployee.objects.create(
            employee_code='F-001',
            name='أحمد تشطيب',
            job=self.job_finishing,
            monthly_salary=8500.0,
            national_id='29901011234567',
            is_active=True,
        )
        self.emp_crew = HREmployee.objects.create(
            employee_code='C-002',
            name='محمود عمال',
            job=self.job_crew,
            monthly_salary=6200.0,
            national_id='29802021234567',
            is_active=True,
        )
        self.emp_sew = HREmployee.objects.create(
            employee_code='S-003',
            name='حسن خياطة',
            job=self.job_sewing,
            monthly_salary=7100.0,
            national_id='29703031234567',
            is_active=True,
        )
        self.emp_admin = HREmployee.objects.create(
            employee_code='A-004',
            name='خالد محاسب',
            job=self.job_admin,
            monthly_salary=15000.0,
            national_id='29604041234567',
            is_active=True,
        )
        self.emp_inactive = HREmployee.objects.create(
            employee_code='F-005',
            name='عامل غير نشط',
            job=self.job_finishing,
            monthly_salary=5000.0,
            is_active=False,
        )

        # Standard legacy model at qc_after_sewing ready for finishing
        self.model = ModelItem.objects.create(
            model_code='FIN-100',
            model_type='بيجامة',
            status='العد بعد المكن',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'qc_after_sewing', 'pants': 'qc_after_sewing'},
            qc_shirt_pieces=240,
            qc_pants_pieces=235,
            total_cut_pieces=250,
            sewing_shirt_workshop='ورشة مكن السلام',
        )
        SewingDispatch.objects.create(
            model=self.model,
            piece_type='shirt',
            piece_label='تيشرت',
            workshop_name='ورشة مكن السلام',
            pieces_count=240,
            received_pieces=240,
            expected_delivery_date=self.two_days_ago,
            status='تم الاستلام',
        )

    def _client_for(self, profile: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return c

    # ------------------------------------------------------------------
    # 1. Start finishing with pieces_count, routing_group_id / piece_label & reminder
    # ------------------------------------------------------------------
    def test_start_finishing_with_pieces_count_routing_group_and_reminder(self):
        c = self._client_for(self.editor)

        # A) Legacy model with explicit pieces_count, piece_label & daily_log_reminder_enabled=False
        resp = c.post(
            f'/api/models/{self.model.client_id}/start_finishing/',
            {
                'parts': ['shirt'],
                'pieces_count': 238,
                'piece_label': 'تيشرت مطبوع',
                'vendor_name': 'ورشة تشطيب النيل',
                'entry_date': self.two_days_ago.isoformat(),
                'daily_log_reminder_enabled': False,
            },
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        fin_data = resp.data['finishingRecords'][0]
        self.assertEqual(fin_data['pieces_count'], 238)
        self.assertEqual(fin_data['piece_label'], 'تيشرت مطبوع')
        self.assertFalse(fin_data['daily_log_reminder_enabled'])
        self.assertEqual(fin_data['sewing_workshop_name'], 'ورشة مكن السلام')
        self.assertEqual(fin_data['logged_days_count'], 0)
        self.assertEqual(fin_data['total_logged_entries'], 0)

        # B) Custom-routed model with distinct routing groups (no unique_together collision)
        custom_model = ModelItem.objects.create(
            model_code='FIN-CUSTOM-200',
            model_type='طقم مخصص',
            status='العد بعد المكن',
            routing_mode='custom',
            total_cut_pieces=150,
        )
        grp_top = ModelRoutingGroup.objects.create(
            model_item=custom_model, name='توب أمامي وكم', garment_type='shirt', sort_order=1
        )
        grp_bot = ModelRoutingGroup.objects.create(
            model_item=custom_model, name='شورت مطبوع', garment_type='pants', sort_order=2
        )
        p1 = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=grp_top, name='صدر', current_step_index=1
        )
        p2 = ModelRoutingPiece.objects.create(
            model_item=custom_model, group=grp_bot, name='شورت', current_step_index=1
        )
        ModelRoutingStep.objects.create(piece=p1, step_index=1, stage_key='finishing', label='تشطيب')
        ModelRoutingStep.objects.create(piece=p2, step_index=1, stage_key='finishing', label='تشطيب')
        SewingDispatch.objects.create(
            model=custom_model,
            piece_type=grp_top.name,
            piece_label=grp_top.name,
            routing_group=grp_top,
            workshop_name='ورشة التوب المخصصة',
            pieces_count=150,
            received_pieces=150,
            expected_delivery_date=self.two_days_ago,
            status='تم الاستلام',
        )

        r1 = c.post(
            f'/api/models/{custom_model.client_id}/start_finishing/',
            {
                'routing_group_id': grp_top.pk,
                'pieces_count': 148,
                'vendor_name': 'ورشة تشطيب 1',
            },
            format='json',
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED, r1.data)
        self.assertEqual(r1.data['finishingRecords'][0]['routing_group_id'], grp_top.pk)
        self.assertEqual(r1.data['finishingRecords'][0]['piece_label'], 'توب أمامي وكم')
        self.assertEqual(r1.data['finishingRecords'][0]['pieces_count'], 148)
        self.assertEqual(r1.data['finishingRecords'][0]['sewing_workshop_name'], 'ورشة التوب المخصصة')
        self.assertTrue(r1.data['finishingRecords'][0]['daily_log_reminder_enabled'])

        r2 = c.post(
            f'/api/models/{custom_model.client_id}/start_finishing/',
            {
                'routing_group_id': grp_bot.pk,
                'piece_label': 'شورت تشطيب خاص',
                'pieces_count': 145,
                'vendor_name': 'ورشة تشطيب 2',
            },
            format='json',
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED, r2.data)
        self.assertEqual(r2.data['finishingRecords'][0]['routing_group_id'], grp_bot.pk)
        self.assertEqual(r2.data['finishingRecords'][0]['piece_label'], 'شورت تشطيب خاص')
        self.assertEqual(FinishingRecord.objects.filter(model=custom_model).count(), 2)

        # C) Legacy FinishingRecord with pieces_count=0 falls back to _model_part_pieces in serializer
        legacy_pants = FinishingRecord.objects.create(
            model=self.model, part_type='pants', pieces_count=0, entry_date=self.yesterday
        )
        state_resp = c.get('/api/state/')
        self.assertEqual(state_resp.status_code, status.HTTP_200_OK)
        pants_row = next(r for r in state_resp.data['finishingRecords'] if r['id'] == legacy_pants.client_id)
        self.assertEqual(pants_row['pieces_count'], 235)

    # ------------------------------------------------------------------
    # 2. Safe HR workers lookup (no hr_employees perm needed, zero salary/national_id leaked)
    # ------------------------------------------------------------------
    def test_finishing_workers_endpoint_permissions_sorting_and_no_pii_leak(self):
        # User with assembly_packaging_view ONLY (no hr_employees) can read workers
        c_view = self._client_for(self.viewer)
        resp = c_view.get('/api/finishing-records/workers/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        data = resp.data
        names = [w['name'] for w in data]
        self.assertIn('أحمد تشطيب', names)
        self.assertIn('محمود عمال', names)
        self.assertIn('حسن خياطة', names)
        self.assertNotIn('خالد محاسب', names)
        self.assertNotIn('عامل غير نشط', names)

        # 'finishing' and 'crow' appear before 'sewing'
        self.assertLess(names.index('أحمد تشطيب'), names.index('حسن خياطة'))
        self.assertLess(names.index('محمود عمال'), names.index('حسن خياطة'))

        # Strictly no salary / national_id fields leaked
        allowed_keys = {'id', 'employee_code', 'name', 'job_title', 'department', 'department_label'}
        for row in data:
            self.assertEqual(set(row.keys()), allowed_keys)
            self.assertNotIn('monthly_salary', row)
            self.assertNotIn('national_id', row)

        # User without assembly_packaging permission is denied (403)
        c_other = self._client_for(self.other_user)
        resp_denied = c_other.get('/api/finishing-records/workers/')
        self.assertEqual(resp_denied.status_code, status.HTTP_403_FORBIDDEN)

    # ------------------------------------------------------------------
    # 3. GET/PUT daily-logs across multiple days & ZERO /api/state/ cache bust
    # ------------------------------------------------------------------
    def test_daily_logs_crud_freehand_and_no_state_cache_bust(self):
        fin_rec = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            piece_label='تيشرت',
            pieces_count=240,
            entry_date=self.two_days_ago,
            vendor_name='ورشة تشطيب المصنع',
        )

        # View-only user can GET but cannot PUT
        c_view = self._client_for(self.viewer)
        get_v = c_view.get(f'/api/finishing-records/{fin_rec.client_id}/daily-logs/')
        self.assertEqual(get_v.status_code, status.HTTP_200_OK)
        self.assertEqual(
            get_v.data['available_dates'],
            [self.two_days_ago.isoformat(), self.yesterday.isoformat(), self.today.isoformat()],
        )
        put_v = c_view.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {'work_date': self.yesterday.isoformat(), 'entries': [{'worker_name': 'تست'}]},
            format='json',
        )
        self.assertEqual(put_v.status_code, status.HTTP_403_FORBIDDEN)

        # Editor saves Day 1 (two_days_ago) with HR employee + custom free-hand worker + blank row ignored
        c_edit = self._client_for(self.editor)
        state_ver_before = get_cache_version('state', ttl_seconds=0)
        notif_ver_before = get_cache_version('notifications', ttl_seconds=0)

        put_day1 = c_edit.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {
                'work_date': self.two_days_ago.isoformat(),
                'entries': [
                    {
                        'employee_id': self.emp_fin.pk,
                        'worker_name': self.emp_fin.name,
                        'color_name': 'أسود',
                        'size_name': 'L',
                        'stage_task': 'تنظيف خيوط',
                        'notes': 'تم بالكامل',
                    },
                    {
                        'employee_id': None,
                        'worker_name': 'عامل خارجي حر',
                        'color_name': 'أبيض',
                        'size_name': 'M',
                        'stage_task': 'تطبيق وتشطيب',
                        'notes': '',
                    },
                    {
                        'employee_id': None,
                        'worker_name': '   ',
                        'color_name': 'أحمر',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(put_day1.status_code, status.HTTP_200_OK, put_day1.data)
        self.assertEqual(len(put_day1.data['entries']), 2)
        self.assertEqual(put_day1.data['entries'][0]['employee_id'], self.emp_fin.pk)
        self.assertIsNone(put_day1.data['entries'][1]['employee_id'])
        self.assertEqual(put_day1.data['entries'][1]['worker_name'], 'عامل خارجي حر')
        self.assertEqual(put_day1.data['logged_days_count'], 1)
        self.assertEqual(put_day1.data['total_logged_entries'], 2)

        # CRITICAL: /api/state/ cache version MUST NOT be bumped; notifications MUST be bumped
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)
        self.assertNotEqual(get_cache_version('notifications', ttl_seconds=0), notif_ver_before)

        # Save Day 2 (today) and verify multi-day totals
        put_day2 = c_edit.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {
                'work_date': self.today.isoformat(),
                'entries': [
                    {
                        'employee_id': self.emp_crew.pk,
                        'worker_name': self.emp_crew.name,
                        'color_name': 'كحلي',
                        'size_name': 'XL',
                        'stage_task': 'عراوي وزراير',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(put_day2.status_code, status.HTTP_200_OK, put_day2.data)
        self.assertEqual(put_day2.data['logged_days_count'], 2)
        self.assertEqual(put_day2.data['total_logged_entries'], 3)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # Verify GET returns both days cleanly
        get_after = c_edit.get(f'/api/finishing-records/{fin_rec.client_id}/daily-logs/')
        self.assertEqual(get_after.status_code, status.HTTP_200_OK)
        self.assertEqual(len(get_after.data['days'][self.two_days_ago.isoformat()]), 2)
        self.assertEqual(len(get_after.data['days'][self.today.isoformat()]), 1)

        # Out-of-bounds dates rejected (before entry_date or in the future)
        bad_early = c_edit.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {'work_date': (self.two_days_ago - timedelta(days=1)).isoformat(), 'entries': []},
            format='json',
        )
        self.assertEqual(bad_early.status_code, status.HTTP_400_BAD_REQUEST)

        bad_future = c_edit.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {'work_date': (self.today + timedelta(days=1)).isoformat(), 'entries': []},
            format='json',
        )
        self.assertEqual(bad_future.status_code, status.HTTP_400_BAD_REQUEST)

        # Verify AuditLog recorded
        self.assertTrue(
            AuditLog.objects.filter(target_name=self.model.model_code, section='الأسمبلي والأمبالاج').exists()
        )

    # ------------------------------------------------------------------
    # 4. Missing-yesterday notification lifecycle & toggle-reminder cache protection
    # ------------------------------------------------------------------
    def test_missing_yesterday_notification_appears_and_clears_on_log_or_toggle(self):
        fin_rec = FinishingRecord.objects.create(
            model=self.model,
            part_type='shirt',
            piece_label='تيشرت',
            pieces_count=240,
            entry_date=self.two_days_ago,
            daily_log_reminder_enabled=True,
        )
        expected_notif_key = f'finishing-missing-log-{fin_rec.client_id}-{self.yesterday.isoformat()}'

        c_edit = self._client_for(self.editor)
        c_other = self._client_for(self.other_user)
        c_sudo = self._client_for(self.sudo_user)

        # 1) Notification appears for user with assembly_packaging permission (and sudo), NOT for user without perm
        res_edit = c_edit.get('/api/notifications/')
        self.assertEqual(res_edit.status_code, status.HTTP_200_OK)
        notif_ids = [n['id'] for n in res_edit.data['notifications']]
        self.assertIn(expected_notif_key, notif_ids)

        res_other = c_other.get('/api/notifications/')
        self.assertEqual(res_other.status_code, status.HTTP_200_OK)
        self.assertNotIn(expected_notif_key, [n['id'] for n in res_other.data['notifications']])

        # 2) Toggle reminder OFF -> notification disappears AND /api/state/ cache is NOT busted
        state_ver_before = get_cache_version('state', ttl_seconds=0)
        tog_off = c_sudo.post(
            f'/api/finishing-records/{fin_rec.client_id}/toggle-reminder/',
            {'enabled': False},
            format='json',
        )
        self.assertEqual(tog_off.status_code, status.HTTP_200_OK)
        self.assertFalse(tog_off.data['daily_log_reminder_enabled'])
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        res_after_off = c_edit.get('/api/notifications/')
        self.assertNotIn(expected_notif_key, [n['id'] for n in res_after_off.data['notifications']])

        # 3) Toggle reminder back ON (omitting body toggles False -> True) -> notification reappears
        tog_on = c_edit.post(
            f'/api/finishing-records/{fin_rec.client_id}/toggle-reminder/',
            {},
            format='json',
        )
        self.assertEqual(tog_on.status_code, status.HTTP_200_OK)
        self.assertTrue(tog_on.data['daily_log_reminder_enabled'])
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        res_after_on = c_edit.get('/api/notifications/')
        self.assertIn(expected_notif_key, [n['id'] for n in res_after_on.data['notifications']])

        # 4) Log an entry for yesterday -> notification disappears immediately
        put_y = c_edit.put(
            f'/api/finishing-records/{fin_rec.client_id}/daily-logs/',
            {
                'work_date': self.yesterday.isoformat(),
                'entries': [
                    {
                        'employee_id': self.emp_fin.pk,
                        'worker_name': self.emp_fin.name,
                        'color_name': 'رمادي',
                        'size_name': 'M',
                        'stage_task': 'تشطيب نهائي',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(put_y.status_code, status.HTTP_200_OK)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        res_after_log = c_edit.get('/api/notifications/')
        self.assertNotIn(expected_notif_key, [n['id'] for n in res_after_log.data['notifications']])
