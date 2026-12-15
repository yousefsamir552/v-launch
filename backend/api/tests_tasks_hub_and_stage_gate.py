import io
from datetime import date, timedelta
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.utils import timezone
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .models import (
    AppNotification,
    AuditLog,
    CuttingRecord,
    DelegatedTask,
    Fabric,
    FabricColor,
    ModelItem,
    ModelRequirement,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    PersonalTask,
    QCRecord,
    Role,
    UserProfile,
    RANK_LEVEL_TWO,
    RANK_LEVEL_THREE,
)
from .services import ensure_initial_seed
from .services_routing import save_model_routing
from .services_tasks import process_task_escalations


def _make_png_bytes() -> bytes:
    buf = io.BytesIO()
    img = Image.new('RGB', (16, 16), color=(66, 133, 244))
    img.save(buf, format='PNG')
    return buf.getvalue()


def _make_wav_bytes() -> bytes:
    # Minimal valid RIFF....WAVE header
    return b'RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00'


class TasksHubAndStageGateTests(APITestCase):
    def setUp(self):
        ensure_initial_seed()
        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-tasks-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        # Role with NO task permissions
        self.none_role = Role.objects.create(
            name='بدون مهام',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={},
        )
        self.none_user = UserProfile.objects.create(
            username='no_tasks_u',
            real_name='مستخدم بلا صلاحيات مهام',
            role=self.none_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-tasks-none',
        )

        # Role with ONLY tasks_personal
        self.personal_role = Role.objects.create(
            name='مهام شخصية فقط',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'tasks_personal': True},
        )
        self.personal_user_a = UserProfile.objects.create(
            username='personal_a',
            real_name='أحمد شخصي',
            role=self.personal_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-tasks-personal-a',
        )
        self.personal_user_b = UserProfile.objects.create(
            username='personal_b',
            real_name='محمود شخصي',
            role=self.personal_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-tasks-personal-b',
        )

        # Role with ONLY legacy executive_dashboard -> must inherit tasks_automated
        self.legacy_exec_role = Role.objects.create(
            name='لوحة صباحية قديمة',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'executive_dashboard': True},
        )
        self.legacy_exec_user = UserProfile.objects.create(
            username='legacy_exec_u',
            real_name='مدير متابعة قديم',
            role=self.legacy_exec_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-tasks-legacy-exec',
        )

        # Role with ONLY tasks_automated (new permission)
        self.auto_role = Role.objects.create(
            name='مهام تلقائية فقط',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'tasks_automated': True},
        )
        self.auto_user = UserProfile.objects.create(
            username='auto_u',
            real_name='متابع تلقائي',
            role=self.auto_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-tasks-auto',
        )

        # Assignee with ONLY tasks_delegated
        self.assignee_role = Role.objects.create(
            name='مستقبل مهام فقط',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'tasks_delegated': True},
        )
        self.assignee_user = UserProfile.objects.create(
            username='worker_ali',
            real_name='علي المنفّذ',
            role=self.assignee_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-tasks-assignee',
        )
        self.other_assignee = UserProfile.objects.create(
            username='worker_omar',
            real_name='عمر المنفّذ',
            role=self.assignee_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-tasks-assignee-2',
        )

        # Manager with tasks_delegate + production permissions for testing stage gates
        self.manager_role = Role.objects.create(
            name='مدير توكيل وإنتاج',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={
                'tasks_delegate': True,
                'tasks_delegated': True,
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
            },
        )
        self.manager_user = UserProfile.objects.create(
            username='mgr_hassan',
            real_name='حسن المدير',
            role=self.manager_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-tasks-manager',
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return c

    # ------------------------------------------------------------------
    # 1. Granular Permissions & Sudo Compatibility
    # ------------------------------------------------------------------
    def test_granular_permissions_and_sudo_compatibility(self):
        # User with NO task permissions -> 403 on all task endpoints
        c_none = self._client_for(self.none_user)
        self.assertEqual(c_none.get('/api/tasks/summary/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(c_none.get('/api/tasks/personal/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(c_none.get('/api/tasks/delegated/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(c_none.get('/api/executive-dashboard/').status_code, status.HTTP_403_FORBIDDEN)

        # User with ONLY tasks_personal
        c_pers = self._client_for(self.personal_user_a)
        res_sum = c_pers.get('/api/tasks/summary/')
        self.assertEqual(res_sum.status_code, status.HTTP_200_OK)
        self.assertTrue(res_sum.data['permissions']['tasks_personal'])
        self.assertFalse(res_sum.data['permissions']['tasks_automated'])
        self.assertFalse(res_sum.data['permissions']['tasks_delegated'])
        self.assertFalse(res_sum.data['permissions']['tasks_delegate'])
        self.assertEqual(c_pers.get('/api/tasks/personal/').status_code, status.HTTP_200_OK)
        self.assertEqual(c_pers.get('/api/tasks/delegated/').status_code, status.HTTP_403_FORBIDDEN)

        # Legacy executive_dashboard automatically inherits tasks_automated
        c_leg = self._client_for(self.legacy_exec_user)
        res_leg_sum = c_leg.get('/api/tasks/summary/')
        self.assertEqual(res_leg_sum.status_code, status.HTTP_200_OK)
        self.assertTrue(res_leg_sum.data['permissions']['tasks_automated'])
        self.assertEqual(c_leg.get('/api/executive-dashboard/').status_code, status.HTTP_200_OK)

        # New tasks_automated also grants access to /api/executive-dashboard/
        c_auto = self._client_for(self.auto_user)
        self.assertEqual(c_auto.get('/api/executive-dashboard/').status_code, status.HTTP_200_OK)
        self.assertEqual(c_auto.get('/api/tasks/personal/').status_code, status.HTTP_403_FORBIDDEN)

        # Assignee with ONLY tasks_delegated cannot create delegated tasks
        c_ass = self._client_for(self.assignee_user)
        self.assertEqual(c_ass.get('/api/tasks/delegated/').status_code, status.HTTP_200_OK)
        res_forbid_create = c_ass.post(
            '/api/tasks/delegated/',
            {'title': 'محاولة توكيل', 'assignee_id': self.other_assignee.client_id},
            format='json',
        )
        self.assertEqual(res_forbid_create.status_code, status.HTTP_403_FORBIDDEN)

        # Sudo has all 4 permissions and works cleanly across every endpoint
        c_sudo = self._client_for(self.sudo_user)
        res_sudo_sum = c_sudo.get('/api/tasks/summary/')
        self.assertEqual(res_sudo_sum.status_code, status.HTTP_200_OK)
        self.assertEqual(
            res_sudo_sum.data['permissions'],
            {
                'tasks_personal': True,
                'tasks_automated': True,
                'tasks_delegated': True,
                'tasks_delegate': True,
            },
        )
        res_sudo_p = c_sudo.post('/api/tasks/personal/', {'title': 'مهمة سودو الخاصة'}, format='json')
        self.assertEqual(res_sudo_p.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_sudo_p.data['owner_key'], 'user-sudo')

        res_sudo_d = c_sudo.post(
            '/api/tasks/delegated/',
            {
                'title': 'مهمة من سودو',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
            },
            format='json',
        )
        self.assertEqual(res_sudo_d.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_sudo_d.data['created_by_key'], 'user-sudo')

    # ------------------------------------------------------------------
    # 2. PersonalTask Strict Per-Owner Privacy
    # ------------------------------------------------------------------
    def test_personal_task_strict_owner_privacy(self):
        c_a = self._client_for(self.personal_user_a)
        c_b = self._client_for(self.personal_user_b)
        c_sudo = self._client_for(self.sudo_user)

        created = c_a.post(
            '/api/tasks/personal/',
            {'title': 'مراجعة كشف ألوان الصيف', 'notes': 'سري خاص بأحمد'},
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        task_id = created.data['id']

        # User B cannot list, retrieve, edit, toggle, or delete User A's task
        self.assertEqual(len(c_b.get('/api/tasks/personal/').data['results']), 0)
        self.assertEqual(c_b.get(f'/api/tasks/personal/{task_id}/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(
            c_b.patch(f'/api/tasks/personal/{task_id}/', {'title': 'اختراق'}, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(c_b.post(f'/api/tasks/personal/{task_id}/toggle/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(c_b.delete(f'/api/tasks/personal/{task_id}/').status_code, status.HTTP_404_NOT_FOUND)

        # Even Sudo does not see User A's private personal tasks
        self.assertEqual(c_sudo.get(f'/api/tasks/personal/{task_id}/').status_code, status.HTTP_404_NOT_FOUND)

        # Owner A can toggle, edit, and delete cleanly
        toggled = c_a.post(f'/api/tasks/personal/{task_id}/toggle/')
        self.assertEqual(toggled.status_code, status.HTTP_200_OK)
        self.assertTrue(toggled.data['is_completed'])
        self.assertIsNotNone(toggled.data['completed_at'])

        edited = c_a.patch(f'/api/tasks/personal/{task_id}/', {'title': 'مراجعة كشف ألوان الصيف (محدّث)'}, format='json')
        self.assertEqual(edited.status_code, status.HTTP_200_OK)
        self.assertEqual(edited.data['title'], 'مراجعة كشف ألوان الصيف (محدّث)')

        deleted = c_a.delete(f'/api/tasks/personal/{task_id}/')
        self.assertEqual(deleted.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(PersonalTask.objects.filter(pk=task_id).exists())

    # ------------------------------------------------------------------
    # 3. DelegatedTask Full Lifecycle & Media Upload
    # ------------------------------------------------------------------
    def test_delegated_task_full_lifecycle_and_media(self):
        c_mgr = self._client_for(self.manager_user)
        c_ass = self._client_for(self.assignee_user)
        c_other = self._client_for(self.other_assignee)

        # Upload image & voice note (local fallback when R2 not configured)
        with override_settings(R2_ACCOUNT_ID='', R2_ACCESS_KEY_ID='', R2_SECRET_ACCESS_KEY='', R2_BUCKET_NAME='', R2_PUBLIC_BASE_URL=''):
            img_file = SimpleUploadedFile('sample.png', _make_png_bytes(), content_type='image/png')
            res_img = c_mgr.post('/api/tasks/upload-media/', {'file': img_file, 'media_type': 'image'}, format='multipart')
            self.assertEqual(res_img.status_code, status.HTTP_201_CREATED)
            self.assertTrue(res_img.data['key'].startswith('task_images/'))

            aud_file = SimpleUploadedFile('note.wav', _make_wav_bytes(), content_type='audio/wav')
            res_aud = c_mgr.post(
                '/api/tasks/upload-media/',
                {'file': aud_file, 'media_type': 'voice', 'audio_duration_sec': 25},
                format='multipart',
            )
            self.assertEqual(res_aud.status_code, status.HTTP_201_CREATED)
            self.assertTrue(res_aud.data['key'].startswith('task_voice/'))

            # Create not_urgent task without manager approval
            res_t1 = c_mgr.post(
                '/api/tasks/delegated/',
                {
                    'title': 'تجهيز عينات الأزرار',
                    'description': 'مراجعة الكميات مع المخزن',
                    'assignee_id': self.assignee_user.client_id,
                    'urgency_mode': 'not_urgent',
                    'requires_ack': True,
                    'requires_manager_approval': False,
                    'image_url': res_img.data['url'],
                    'image_key': res_img.data['key'],
                    'audio_url': res_aud.data['url'],
                    'audio_key': res_aud.data['key'],
                    'audio_duration_sec': 25,
                },
                format='json',
            )
            self.assertEqual(res_t1.status_code, status.HTTP_201_CREATED)
            t1_id = res_t1.data['id']
            self.assertEqual(res_t1.data['urgency_mode'], 'not_urgent')
            self.assertEqual(res_t1.data['status'], 'open')

            # Local media serving: assignee allowed, unrelated user 403
            self.assertEqual(c_ass.get(res_img.data['url']).status_code, status.HTTP_200_OK)
            self.assertEqual(c_other.get(res_img.data['url']).status_code, status.HTTP_403_FORBIDDEN)

        # Other assignee cannot see task assigned to worker_ali
        self.assertEqual(c_other.get(f'/api/tasks/delegated/{t1_id}/').status_code, status.HTTP_404_NOT_FOUND)

        # Edit not_urgent -> deadline
        next_week = (timezone.localdate() + timedelta(days=5)).isoformat()
        res_edit = c_mgr.patch(
            f'/api/tasks/delegated/{t1_id}/',
            {'urgency_mode': 'deadline', 'due_date': next_week},
            format='json',
        )
        self.assertEqual(res_edit.status_code, status.HTTP_200_OK)
        self.assertEqual(res_edit.data['urgency_mode'], 'deadline')
        self.assertEqual(res_edit.data['due_date'], next_week)

        # Assignee acknowledges -> in_progress + acknowledged_at
        res_ack = c_ass.post(f'/api/tasks/delegated/{t1_id}/acknowledge/')
        self.assertEqual(res_ack.status_code, status.HTTP_200_OK)
        self.assertEqual(res_ack.data['status'], 'in_progress')
        self.assertIsNotNone(res_ack.data['acknowledged_at'])

        # Assignee completes without manager approval -> completed immediately
        res_comp = c_ass.post(
            f'/api/tasks/delegated/{t1_id}/complete/',
            {'completion_note': 'تم تجهيز جميع الأزرار بالكامل'},
            format='json',
        )
        self.assertEqual(res_comp.status_code, status.HTTP_200_OK)
        self.assertEqual(res_comp.data['status'], 'completed')
        self.assertIsNotNone(res_comp.data['completed_at'])
        self.assertEqual(res_comp.data['completion_note'], 'تم تجهيز جميع الأزرار بالكامل')

        # Task 2 with requires_manager_approval=True: complete -> pending_approval -> reject -> complete -> approve
        res_t2 = c_mgr.post(
            '/api/tasks/delegated/',
            {
                'title': 'فحص عينة الطباعة',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
                'requires_manager_approval': True,
            },
            format='json',
        )
        self.assertEqual(res_t2.status_code, status.HTTP_201_CREATED)
        t2_id = res_t2.data['id']

        res_c2 = c_ass.post(f'/api/tasks/delegated/{t2_id}/complete/', {'completion_note': 'تم الفحص'}, format='json')
        self.assertEqual(res_c2.status_code, status.HTTP_200_OK)
        self.assertEqual(res_c2.data['status'], 'pending_approval')

        # Manager rejects with note -> returns to in_progress
        res_rej = c_mgr.post(
            f'/api/tasks/delegated/{t2_id}/reject/',
            {'rejection_note': 'يرجى إعادة مراجعة درجة اللون الأحمر'},
            format='json',
        )
        self.assertEqual(res_rej.status_code, status.HTTP_200_OK)
        self.assertEqual(res_rej.data['status'], 'in_progress')
        self.assertEqual(res_rej.data['rejection_note'], 'يرجى إعادة مراجعة درجة اللون الأحمر')

        # Assignee completes again -> pending_approval -> Manager approves -> completed
        res_c2_again = c_ass.post(f'/api/tasks/delegated/{t2_id}/complete/', {'completion_note': 'تم التعديل'}, format='json')
        self.assertEqual(res_c2_again.data['status'], 'pending_approval')

        res_app = c_mgr.post(f'/api/tasks/delegated/{t2_id}/approve/')
        self.assertEqual(res_app.status_code, status.HTTP_200_OK)
        self.assertEqual(res_app.data['status'], 'completed')
        self.assertEqual(res_app.data['approved_by_name'], self.manager_user.real_name)
        self.assertIsNotNone(res_app.data['approved_at'])

        # AuditLog entries recorded for delegated tasks
        self.assertTrue(AuditLog.objects.filter(section='قائمة المهام', target_name='فحص عينة الطباعة').exists())

    # ------------------------------------------------------------------
    # 4. Model Stage Gate Blocker — Legacy Model
    # ------------------------------------------------------------------
    def test_legacy_model_stage_gate_blocker_and_release_modes(self):
        c_mgr = self._client_for(self.manager_user)
        c_ass = self._client_for(self.assignee_user)

        legacy_model = ModelItem.objects.create(
            model_code='GATE-LEG-101',
            status='في القص',
            routing_mode='legacy',
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            garment_composition='single_piece',
            garment_parts=['single'],
            part_stages={'single': 'qc_after_print'},
            accessories_ready_for_sewing=True,
        )

        # Place gate on sewing with requires_manager_approval=True
        res_gate = c_mgr.post(
            '/api/tasks/delegated/',
            {
                'title': 'تأكيد اعتماد عينة المكن',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
                'linked_model_id': legacy_model.client_id,
                'blocks_model_progression': True,
                'blocked_stage_code': 'sewing',
                'requires_manager_approval': True,
            },
            format='json',
        )
        self.assertEqual(res_gate.status_code, status.HTTP_201_CREATED)
        gate_task_id = res_gate.data['id']
        self.assertTrue(res_gate.data['is_gate_active'])

        sewing_payload = {
            'workshop_name': 'ورشة النصر',
            'pieces_count': 50,
            'expected_delivery_date': (timezone.localdate() + timedelta(days=3)).isoformat(),
            'piece_type': 'single',
        }

        # While open -> 409 Conflict with Arabic message & blocking_tasks
        res_b1 = c_mgr.post(f'/api/models/{legacy_model.client_id}/dispatch_to_sewing/', sewing_payload, format='json')
        self.assertEqual(res_b1.status_code, status.HTTP_409_CONFLICT)
        self.assertIn('الموديل متوقف مؤقتاً', res_b1.data['detail'])
        self.assertIn('تأكيد اعتماد عينة المكن', res_b1.data['detail'])
        self.assertEqual(len(res_b1.data['blocking_tasks']), 1)

        # While in_progress (acknowledged) -> still 409 Conflict
        c_ass.post(f'/api/tasks/delegated/{gate_task_id}/acknowledge/')
        res_b2 = c_mgr.post(f'/api/models/{legacy_model.client_id}/dispatch_to_sewing/', sewing_payload, format='json')
        self.assertEqual(res_b2.status_code, status.HTTP_409_CONFLICT)

        # While pending_approval (completed by assignee, awaiting manager approval) -> STILL 409 Conflict!
        c_ass.post(f'/api/tasks/delegated/{gate_task_id}/complete/', {'completion_note': 'جاهز'}, format='json')
        res_b3 = c_mgr.post(f'/api/models/{legacy_model.client_id}/dispatch_to_sewing/', sewing_payload, format='json')
        self.assertEqual(res_b3.status_code, status.HTTP_409_CONFLICT)
        self.assertIn('بانتظار موافقة المدير', res_b3.data['detail'])

        # Manager approves -> gate unlocks automatically -> sewing dispatch succeeds!
        res_app = c_mgr.post(f'/api/tasks/delegated/{gate_task_id}/approve/')
        self.assertEqual(res_app.status_code, status.HTTP_200_OK)
        self.assertFalse(res_app.data['is_gate_active'])

        res_ok = c_mgr.post(f'/api/models/{legacy_model.client_id}/dispatch_to_sewing/', sewing_payload, format='json')
        self.assertEqual(res_ok.status_code, status.HTTP_200_OK)

        # Test emergency override-gate on dozens stage
        legacy_model.status = 'جاهز للدَست'
        legacy_model.part_stages = {'single': 'dest'}
        legacy_model.count_after_sewing = 50
        legacy_model.save()

        res_doz_gate = c_mgr.post(
            '/api/tasks/delegated/',
            {
                'title': 'توريد كراتين الدست',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
                'linked_model_id': legacy_model.client_id,
                'blocks_model_progression': True,
                'blocked_stage_code': 'dozens',
                'requires_manager_approval': True,
            },
            format='json',
        )
        doz_task_id = res_doz_gate.data['id']

        res_doz_blocked = c_mgr.post('/api/dozens/start/', {'model_id': legacy_model.client_id}, format='json')
        self.assertEqual(res_doz_blocked.status_code, status.HTTP_409_CONFLICT)

        # Emergency override unlocks dozens immediately and records AuditLog
        res_ovr = c_mgr.post(
            f'/api/tasks/delegated/{doz_task_id}/override-gate/',
            {'reason': 'الموظف في إجازة وتم توفير الكراتين بديلاً'},
            format='json',
        )
        self.assertEqual(res_ovr.status_code, status.HTTP_200_OK)
        self.assertFalse(res_ovr.data['is_gate_active'])
        self.assertIsNotNone(res_ovr.data['gate_overridden_at'])
        self.assertTrue(
            AuditLog.objects.filter(section='قائمة المهام', details__icontains='فك إيقاف اضطراري').exists()
        )

        res_doz_ok = c_mgr.post('/api/dozens/start/', {'model_id': legacy_model.client_id}, format='json')
        self.assertEqual(res_doz_ok.status_code, status.HTTP_201_CREATED)

        # Test auto-release when requires_manager_approval=False (on cutting / issue_fabric_to_cutting)
        fab = Fabric.objects.create(name='قطن اختباري', unit='كيلو')
        fcol = FabricColor.objects.create(fabric=fab, color_name='أبيض', color_code='W-1', quantity=100)
        cut_model = ModelItem.objects.create(model_code='GATE-CUT-102', status='مرحلة التصميم', routing_mode='legacy')
        ModelRequirement.objects.create(model=cut_model, color=fcol, part_name='تيشرت', planned_quantity=10)

        res_cut_gate = c_mgr.post(
            '/api/tasks/delegated/',
            {
                'title': 'اعتماد الماركر قبل القص',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
                'linked_model_id': cut_model.client_id,
                'blocks_model_progression': True,
                'blocked_stage_code': 'cutting',
                'requires_manager_approval': False,
            },
            format='json',
        )
        cut_task_id = res_cut_gate.data['id']

        res_cut_blocked = c_mgr.post(f'/api/models/{cut_model.client_id}/issue_fabric_to_cutting/', {}, format='json')
        self.assertEqual(res_cut_blocked.status_code, status.HTTP_409_CONFLICT)

        # Assignee completes (requires_manager_approval=False) -> unlocks automatically!
        c_ass.post(f'/api/tasks/delegated/{cut_task_id}/complete/', {'completion_note': 'تم الاعتماد'}, format='json')
        res_cut_ok = c_mgr.post(f'/api/models/{cut_model.client_id}/issue_fabric_to_cutting/', {}, format='json')
        self.assertEqual(res_cut_ok.status_code, status.HTTP_200_OK)

    # ------------------------------------------------------------------
    # 5. Model Stage Gate Blocker — Dynamic Routing Model (0054–0056)
    # ------------------------------------------------------------------
    def test_dynamic_routing_model_step_specific_stage_gate(self):
        c_mgr = self._client_for(self.manager_user)
        c_ass = self._client_for(self.assignee_user)

        custom_model = ModelItem.objects.create(
            model_code='GATE-DYN-201',
            status='في القص',
            routing_mode='custom',
        )
        save_model_routing(
            custom_model,
            {
                'groups': [{'temp_id': 'g1', 'name': 'تيشرت', 'garment_type': 'shirt'}],
                'pieces': [
                    {
                        'name': 'صدر تيشرت',
                        'group_temp_id': 'g1',
                        'canvas_layout': {
                            'nodes': [
                                {'id': 'n1', 'stage_key': 'cutting', 'x': 0, 'y': 0},
                                {'id': 'n2', 'stage_key': 'printing', 'x': 200, 'y': 0},
                                {'id': 'n3', 'stage_key': 'sewing', 'x': 400, 'y': 0},
                            ],
                            'edges': [
                                {'id': 'e1', 'from': 'n1', 'to': 'n2', 'is_loop': False},
                                {'id': 'e2', 'from': 'n2', 'to': 'n3', 'is_loop': False},
                            ],
                        },
                    },
                    {
                        'name': 'ظهر تيشرت',
                        'group_temp_id': 'g1',
                        'canvas_layout': {
                            'nodes': [
                                {'id': 'm1', 'stage_key': 'cutting', 'x': 0, 'y': 0},
                                {'id': 'm2', 'stage_key': 'printing', 'x': 200, 'y': 0},
                                {'id': 'm3', 'stage_key': 'sewing', 'x': 400, 'y': 0},
                            ],
                            'edges': [
                                {'id': 'f1', 'from': 'm1', 'to': 'm2', 'is_loop': False},
                                {'id': 'f2', 'from': 'm2', 'to': 'm3', 'is_loop': False},
                            ],
                        },
                    },
                ],
            },
        )
        group = ModelRoutingGroup.objects.get(model_item=custom_model)
        front_piece = ModelRoutingPiece.objects.get(model_item=custom_model, name='صدر تيشرت')
        back_piece = ModelRoutingPiece.objects.get(model_item=custom_model, name='ظهر تيشرت')

        # Record cutting & advance both pieces to step #2 (printing)
        CuttingRecord.objects.create(
            model=custom_model,
            routing_group=group,
            part_type=group.name,
            cutter_name='قصاص',
            pieces_count=80,
            layers_count=10,
            pieces_per_layer=8,
        )
        front_piece.current_step_index = 2
        front_piece.save(update_fields=['current_step_index'])
        back_piece.current_step_index = 2
        back_piece.save(update_fields=['current_step_index'])

        front_print_step = ModelRoutingStep.objects.get(piece=front_piece, stage_key='printing')

        # Place gate ONLY on front_piece's printing step
        res_gate = c_mgr.post(
            '/api/tasks/delegated/',
            {
                'title': 'تعديل شبلونة طباعة الصدر',
                'assignee_id': self.assignee_user.client_id,
                'urgency_mode': 'urgent',
                'linked_model_id': custom_model.client_id,
                'blocks_model_progression': True,
                'blocked_routing_step_id': front_print_step.pk,
                'requires_manager_approval': True,
            },
            format='json',
        )
        self.assertEqual(res_gate.status_code, status.HTTP_201_CREATED)
        dyn_task_id = res_gate.data['id']
        self.assertEqual(res_gate.data['blocked_routing_step_id'], front_print_step.pk)
        self.assertEqual(res_gate.data['blocked_stage_code'], 'printing')

        # Front piece print dispatch -> 409 Conflict!
        res_front_blocked = c_mgr.post(
            '/api/dispatches/',
            {
                'model_id': custom_model.client_id,
                'routing_piece_id': front_piece.pk,
                'shop_name': 'مطبعة الأهرام',
                'pieces_count': 40,
            },
            format='json',
        )
        self.assertEqual(res_front_blocked.status_code, status.HTTP_409_CONFLICT)
        self.assertIn('تعديل شبلونة طباعة الصدر', res_front_blocked.data['detail'])

        # Back piece print dispatch -> NOT blocked (201 Created)!
        res_back_ok = c_mgr.post(
            '/api/dispatches/',
            {
                'model_id': custom_model.client_id,
                'routing_piece_id': back_piece.pk,
                'shop_name': 'مطبعة الأهرام',
                'pieces_count': 40,
            },
            format='json',
        )
        self.assertEqual(res_back_ok.status_code, status.HTTP_201_CREATED)

        # Complete + Approve unlocks front piece printing step!
        c_ass.post(f'/api/tasks/delegated/{dyn_task_id}/complete/', {'completion_note': 'تم التعديل'}, format='json')
        # Still blocked in pending_approval
        res_still_blocked = c_mgr.post(
            '/api/dispatches/',
            {
                'model_id': custom_model.client_id,
                'routing_piece_id': front_piece.pk,
                'shop_name': 'مطبعة الأهرام',
                'pieces_count': 40,
            },
            format='json',
        )
        self.assertEqual(res_still_blocked.status_code, status.HTTP_409_CONFLICT)

        c_mgr.post(f'/api/tasks/delegated/{dyn_task_id}/approve/')
        res_front_ok = c_mgr.post(
            '/api/dispatches/',
            {
                'model_id': custom_model.client_id,
                'routing_piece_id': front_piece.pk,
                'shop_name': 'مطبعة الأهرام',
                'pieces_count': 40,
            },
            format='json',
        )
        self.assertEqual(res_front_ok.status_code, status.HTTP_201_CREATED)

    # ------------------------------------------------------------------
    # 6. Automated Escalation Logic (Idempotent + Reset on Due Date Extend)
    # ------------------------------------------------------------------
    def test_idempotent_escalation_and_reset_on_edit(self):
        c_mgr = self._client_for(self.manager_user)
        now = timezone.now()
        yesterday = now - timedelta(days=1)
        yesterday_date = timezone.localdate(yesterday)

        # Urgent task created yesterday (still open)
        urgent_task = DelegatedTask.objects.create(
            title='مراجعة عاجلة للأقمشة',
            created_by=self.manager_user,
            created_by_key=self.manager_user.client_id,
            created_by_name=self.manager_user.real_name,
            assignee=self.assignee_user,
            assignee_key=self.assignee_user.client_id,
            assignee_name=self.assignee_user.real_name,
            urgency_mode='urgent',
            status='open',
        )
        DelegatedTask.objects.filter(pk=urgent_task.pk).update(created_at=yesterday)

        # Deadline task with due_date in the past
        deadline_task = DelegatedTask.objects.create(
            title='تسليم كشف الإكسسوار',
            created_by=self.manager_user,
            created_by_key=self.manager_user.client_id,
            created_by_name=self.manager_user.real_name,
            assignee=self.assignee_user,
            assignee_key=self.assignee_user.client_id,
            assignee_name=self.assignee_user.real_name,
            urgency_mode='deadline',
            due_date=yesterday_date,
            status='in_progress',
        )

        # Urgent task created TODAY -> must NOT escalate yet
        today_urgent = DelegatedTask.objects.create(
            title='مهمة اليوم العاجلة',
            created_by=self.manager_user,
            created_by_key=self.manager_user.client_id,
            created_by_name=self.manager_user.real_name,
            assignee=self.assignee_user,
            assignee_key=self.assignee_user.client_id,
            assignee_name=self.assignee_user.real_name,
            urgency_mode='urgent',
            status='open',
        )

        # First escalation pass
        res1 = process_task_escalations()
        self.assertEqual(res1['escalated_count'], 2)
        self.assertIn(urgent_task.pk, res1['escalated_ids'])
        self.assertIn(deadline_task.pk, res1['escalated_ids'])

        urgent_task.refresh_from_db()
        deadline_task.refresh_from_db()
        today_urgent.refresh_from_db()
        self.assertIsNotNone(urgent_task.escalated_at)
        self.assertIsNotNone(deadline_task.escalated_at)
        self.assertIsNone(today_urgent.escalated_at)

        notif_count_after_first = AppNotification.objects.filter(
            user=self.manager_user, stage='tasks'
        ).count()
        self.assertEqual(notif_count_after_first, 2)

        # Second pass -> idempotent (0 new escalations, 0 duplicate notifications)
        res2 = process_task_escalations()
        self.assertEqual(res2['escalated_count'], 0)
        self.assertEqual(
            AppNotification.objects.filter(user=self.manager_user, stage='tasks').count(),
            2,
        )

        # Manager extends deadline_task due_date to future -> escalated_at resets to None!
        future_date = (timezone.localdate() + timedelta(days=3)).isoformat()
        res_edit = c_mgr.patch(
            f'/api/tasks/delegated/{deadline_task.pk}/',
            {'due_date': future_date},
            format='json',
        )
        self.assertEqual(res_edit.status_code, status.HTTP_200_OK)
        self.assertIsNone(res_edit.data['escalated_at'])

        # Calling escalation again while future due_date -> stays None
        res3 = process_task_escalations()
        self.assertEqual(res3['escalated_count'], 0)
        deadline_task.refresh_from_db()
        self.assertIsNone(deadline_task.escalated_at)
