from datetime import timedelta
import json
from types import SimpleNamespace
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from .models import (
    AppNotification,
    DelegatedTask,
    PersonalTask,
    Role,
    UserProfile,
    WebPushSubscription,
)
from .models_tasks import TASK_URGENCY_DEADLINE, TASK_URGENCY_URGENT, task_user_key
from .services_tasks import process_personal_task_reminders


class PersonalTaskRemindersAndCronTests(TestCase):
    def setUp(self):
        self.client = APIClient()

        self.sudo_role = Role.objects.create(
            name='مدير النظام الأعلى',
            rank_level=0,
            permissions_json={
                'tasks_personal': True,
                'tasks_delegated': True,
                'tasks_delegate': True,
                'tasks_automated': True,
            },
        )
        self.sudo_user = UserProfile.objects.create(
            client_id='user-sudo',
            username='sudo',
            real_name='مدير النظام',
            role=self.sudo_role,
            role_title='مدير النظام',
            rank_level=0,
            is_sudo=True,
            auth_token='tok-rem-sudo',
            is_active=True,
        )
        self.sudo_user.set_password('123456')
        self.sudo_user.save()

        self.worker_role = Role.objects.create(
            name='موظف مهام',
            rank_level=3,
            permissions_json={
                'tasks_personal': True,
                'tasks_delegated': True,
            },
        )
        self.worker = UserProfile.objects.create(
            client_id='user-rem-worker',
            username='rem_worker',
            real_name='أحمد الموظف',
            role=self.worker_role,
            role_title=self.worker_role.name,
            rank_level=3,
            auth_token='tok-rem-worker',
            is_active=True,
        )
        self.worker.set_password('123456')
        self.worker.save()

        self.no_perm_role = Role.objects.create(
            name='بدون مهام شخصية',
            rank_level=3,
            permissions_json={},
        )
        self.no_perm_user = UserProfile.objects.create(
            client_id='user-rem-noperm',
            username='rem_noperm',
            real_name='بدون صلاحية',
            role=self.no_perm_role,
            role_title=self.no_perm_role.name,
            rank_level=3,
            auth_token='tok-rem-noperm',
            is_active=True,
        )
        self.no_perm_user.set_password('123456')
        self.no_perm_user.save()

        self.worker_key = task_user_key(self.worker)
        self.sudo_key = task_user_key(self.sudo_user)

        WebPushSubscription.objects.create(
            owner_key=self.worker_key,
            user=self.worker,
            endpoint='https://push.example.com/rem-worker',
            p256dh='k-worker',
            auth='a-worker',
            is_active=True,
        )
        WebPushSubscription.objects.create(
            owner_key=self.sudo_key,
            user=self.sudo_user,
            endpoint='https://push.example.com/rem-sudo',
            p256dh='k-sudo',
            auth='a-sudo',
            is_active=True,
        )

    def _auth(self, token):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')

    def test_due_personal_task_fires_strictly_once_and_sets_reminded_at(self):
        due_time = timezone.now() - timedelta(minutes=3)
        task = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='مراجعة فاتورة القماش',
            notes='الاتصال بالمورد قبل الساعة 5',
            due_at=due_time,
        )

        with patch('api.services_push.send_push_to_owner') as mock_push:
            first_run = process_personal_task_reminders(owner_key=self.worker_key)
            self.assertEqual(first_run['reminders_sent'], 1)
            self.assertEqual(len(first_run['reminders']), 1)
            self.assertEqual(first_run['reminders'][0]['id'], task.pk)
            self.assertEqual(first_run['reminders'][0]['title'], 'مراجعة فاتورة القماش')
            self.assertIsNotNone(first_run['reminders'][0]['reminded_at'])

            mock_push.assert_called_once()
            call_args, call_kwargs = mock_push.call_args
            self.assertEqual(call_args[0], self.worker_key)
            self.assertEqual(call_kwargs['title'], 'تذكير: مراجعة فاتورة القماش')
            self.assertEqual(call_kwargs['body'], 'الاتصال بالمورد قبل الساعة 5')
            self.assertEqual(call_kwargs['url'], '/?tab=tasks&sub=personal')
            self.assertEqual(call_kwargs['tag'], f'personal-task-{task.pk}')
            self.assertEqual(call_kwargs['category'], 'task')
            self.assertTrue(call_kwargs['require_interaction'])

            task.refresh_from_db()
            self.assertIsNotNone(task.reminded_at)

            # AppNotification created for regular user with target tab 'tasks'
            notif = AppNotification.objects.filter(
                user=self.worker,
                notification_key=f'personal-task-{task.pk}',
            ).first()
            self.assertIsNotNone(notif)
            self.assertEqual(notif.stage, 'tasks')
            self.assertEqual(notif.title, 'تذكير مهمة شخصية: مراجعة فاتورة القماش')
            self.assertFalse(notif.is_read)

            # Second run must NOT re-send (idempotent & race-safe)
            second_run = process_personal_task_reminders(owner_key=self.worker_key)
            self.assertEqual(second_run['reminders_sent'], 0)
            self.assertEqual(second_run['reminders'], [])
            self.assertEqual(mock_push.call_count, 1)

    def test_completed_future_and_no_due_tasks_do_not_fire(self):
        now = timezone.now()
        completed_due = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='مهمة مكتملة متأخرة',
            due_at=now - timedelta(minutes=10),
            is_completed=True,
            completed_at=now - timedelta(minutes=5),
        )
        future_task = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='مهمة مستقبلية',
            due_at=now + timedelta(hours=2),
        )
        no_due_task = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='مهمة بدون وقت',
            due_at=None,
        )

        with patch('api.services_push.send_push_to_owner') as mock_push:
            res = process_personal_task_reminders(owner_key=self.worker_key)
            self.assertEqual(res['reminders_sent'], 0)
            self.assertEqual(res['reminders'], [])
            self.assertEqual(mock_push.call_count, 0)

        for t in (completed_due, future_task, no_due_task):
            t.refresh_from_db()
            self.assertIsNone(t.reminded_at)

    def test_editing_due_at_resets_reminded_at_and_rearms_reminder(self):
        self._auth(self.worker.auth_token)
        past_due = timezone.now() - timedelta(minutes=5)
        create_res = self.client.post(
            '/api/tasks/personal/',
            {
                'title': 'تأكيد شحن الموديل 104',
                'notes': 'شركة الشحن السريع',
                'due_at': past_due.isoformat(),
            },
            format='json',
        )
        self.assertEqual(create_res.status_code, 201)
        self.assertIsNone(create_res.data['reminded_at'])
        task_id = create_res.data['id']

        # First firing via check-reminders endpoint
        with patch('api.services_push.send_push_to_owner') as mock_push:
            check1 = self.client.get('/api/tasks/personal/check-reminders/')
            self.assertEqual(check1.status_code, 200)
            self.assertEqual(check1.data['reminders_sent'], 1)
            self.assertEqual(check1.data['reminders'][0]['id'], task_id)
            self.assertEqual(mock_push.call_count, 1)

        task = PersonalTask.objects.get(pk=task_id)
        original_reminded_at = task.reminded_at
        self.assertIsNotNone(original_reminded_at)

        # Editing only title (not due_at) preserves reminded_at
        patch_title = self.client.patch(
            f'/api/tasks/personal/{task_id}/',
            {'title': 'تأكيد شحن الموديل 104 (محدّث)'},
            format='json',
        )
        self.assertEqual(patch_title.status_code, 200)
        self.assertIsNotNone(patch_title.data['reminded_at'])

        # Postponing due_at to a future time resets reminded_at = None
        future_due = timezone.now() + timedelta(hours=3)
        patch_due = self.client.patch(
            f'/api/tasks/personal/{task_id}/',
            {'due_at': future_due.isoformat()},
            format='json',
        )
        self.assertEqual(patch_due.status_code, 200)
        self.assertIsNone(patch_due.data['reminded_at'])

        # Future due_at does not fire yet
        with patch('api.services_push.send_push_to_owner') as mock_push_future:
            check_future = self.client.get('/api/tasks/personal/check-reminders/')
            self.assertEqual(check_future.status_code, 200)
            self.assertEqual(check_future.data['reminders_sent'], 0)
            self.assertEqual(mock_push_future.call_count, 0)

        # Once that rescheduled time becomes due, it fires cleanly again
        PersonalTask.objects.filter(pk=task_id).update(due_at=timezone.now() - timedelta(seconds=10))
        with patch('api.services_push.send_push_to_owner') as mock_push_again:
            check2 = self.client.get('/api/tasks/personal/check-reminders/')
            self.assertEqual(check2.status_code, 200)
            self.assertEqual(check2.data['reminders_sent'], 1)
            self.assertEqual(check2.data['reminders'][0]['id'], task_id)
            self.assertEqual(mock_push_again.call_count, 1)

    def test_works_for_both_regular_user_and_sudo_and_live_endpoints(self):
        now = timezone.now()
        sudo_task = PersonalTask.objects.create(
            owner_key=self.sudo_key,
            title='مراجعة خطة المصنع — Sudo',
            notes='',
            due_at=now - timedelta(minutes=2),
        )
        worker_task = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='تجهيز كشف الخامات',
            notes='قبل الاجتماع',
            due_at=now - timedelta(minutes=1),
        )

        # Sudo checks via /api/tasks/personal/check-reminders/ — fires ONLY Sudo's task and sends Web Push
        self._auth(self.sudo_user.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp:
            res = self.client.get('/api/tasks/personal/check-reminders/')
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.data['reminders_sent'], 1)
            self.assertEqual(res.data['reminders'][0]['id'], sudo_task.pk)
            self.assertEqual(mock_wp.call_count, 1)
            payload = json.loads(mock_wp.call_args.kwargs['data'])
            self.assertEqual(payload['title'], 'تذكير: مراجعة خطة المصنع — Sudo')
            self.assertEqual(payload['body'], 'حان موعد مهمتك الشخصية')
            self.assertEqual(payload['url'], '/?tab=tasks&sub=personal')
            self.assertEqual(payload['tag'], f'personal-task-{sudo_task.pk}')
            self.assertEqual(payload['category'], 'task')
            self.assertTrue(payload['requireInteraction'])

        # Worker task must still be untouched by Sudo's scoped check
        worker_task.refresh_from_db()
        self.assertIsNone(worker_task.reminded_at)

        # Worker polls /api/tasks/summary/ — fires worker's personal reminder automatically
        self._auth(self.worker.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp_w:
            sum_res = self.client.get('/api/tasks/summary/')
            self.assertEqual(sum_res.status_code, 200)
            self.assertEqual(len(sum_res.data['fired_personal_reminders']), 1)
            self.assertEqual(sum_res.data['fired_personal_reminders'][0]['id'], worker_task.pk)
            self.assertEqual(mock_wp_w.call_count, 1)

        # Worker without tasks_personal permission gets clean empty 200 (no 403 console spam)
        self._auth(self.no_perm_user.auth_token)
        np_res = self.client.get('/api/tasks/personal/check-reminders/')
        self.assertEqual(np_res.status_code, 200)
        self.assertEqual(np_res.data['reminders_sent'], 0)

        # /api/notifications/ poll also triggers due personal reminders
        worker_task2 = PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='تذكير عبر جرس التنبيهات',
            notes='تفاصيل إضافية',
            due_at=now - timedelta(seconds=30),
        )
        self._auth(self.worker.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp_n:
            notif_res = self.client.get('/api/notifications/')
            self.assertEqual(notif_res.status_code, 200)
            self.assertEqual(mock_wp_n.call_count, 1)
            notif_ids = [n['id'] for n in notif_res.data['notifications']]
            self.assertIn(f'personal-task-{worker_task2.pk}', notif_ids)

    @override_settings(CRON_SECRET='')
    def test_cron_endpoint_returns_503_when_secret_unset(self):
        self.client.credentials()
        res_get = self.client.get('/api/tasks/cron/dispatch-reminders/')
        res_post = self.client.post('/api/tasks/cron/dispatch-reminders/', {}, format='json')
        self.assertEqual(res_get.status_code, 503)
        self.assertEqual(res_post.status_code, 503)
        self.assertFalse(res_get.data['ok'])

    @override_settings(CRON_SECRET='super-secret-cron-token-2026')
    def test_cron_endpoint_auth_and_dispatch_both_reminders_and_escalations(self):
        self.client.credentials()

        # Missing token -> 403
        missing = self.client.get('/api/tasks/cron/dispatch-reminders/')
        self.assertEqual(missing.status_code, 403)

        # Wrong header -> 403
        wrong_hdr = self.client.get(
            '/api/tasks/cron/dispatch-reminders/',
            HTTP_X_CRON_SECRET='wrong-token',
        )
        self.assertEqual(wrong_hdr.status_code, 403)

        # Wrong query param -> 403
        wrong_qs = self.client.get('/api/tasks/cron/dispatch-reminders/?token=wrong-token')
        self.assertEqual(wrong_qs.status_code, 403)

        # Wrong Bearer token -> 403
        wrong_bearer = self.client.post(
            '/api/tasks/cron/dispatch-reminders/',
            {},
            format='json',
            HTTP_AUTHORIZATION='Bearer wrong-token',
        )
        self.assertEqual(wrong_bearer.status_code, 403)

        # Seed: 2 due personal tasks (1 regular + 1 Sudo) + 1 future personal task + 1 overdue delegated task
        now = timezone.now()
        PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='تذكير كرون للموظف',
            due_at=now - timedelta(minutes=15),
        )
        PersonalTask.objects.create(
            owner_key=self.sudo_key,
            title='تذكير كرون لـ Sudo',
            due_at=now - timedelta(minutes=5),
        )
        PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='تذكير مستقبلي لا يجب إرساله',
            due_at=now + timedelta(hours=5),
        )
        overdue_delegated = DelegatedTask.objects.create(
            title='مهمة موكلة متأخرة للتصعيد',
            created_by=self.sudo_user,
            created_by_key=self.sudo_key,
            created_by_name=self.sudo_user.real_name,
            assignee=self.worker,
            assignee_key=self.worker_key,
            assignee_name=self.worker.real_name,
            urgency_mode=TASK_URGENCY_DEADLINE,
            due_date=timezone.localdate() - timedelta(days=1),
        )

        # Valid via X-Cron-Secret header (GET)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp:
            ok_hdr = self.client.get(
                '/api/tasks/cron/dispatch-reminders/',
                HTTP_X_CRON_SECRET='super-secret-cron-token-2026',
            )
            self.assertEqual(ok_hdr.status_code, 200)
            self.assertTrue(ok_hdr.data['ok'])
            self.assertEqual(ok_hdr.data['reminders_sent'], 2)
            self.assertEqual(ok_hdr.data['escalations_sent'], 1)
            self.assertIn('checked_at', ok_hdr.data)
            # No sensitive fields or user data leaked
            self.assertEqual(
                set(ok_hdr.data.keys()),
                {'ok', 'reminders_sent', 'escalations_sent', 'checked_at'},
            )
            # 2 personal reminders + 1 escalation push = 3 pushes
            self.assertEqual(mock_wp.call_count, 3)

        overdue_delegated.refresh_from_db()
        self.assertIsNotNone(overdue_delegated.escalated_at)

        # Second call via ?token=... (GET) is idempotent: 0 reminders, 0 escalations
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp2:
            ok_qs = self.client.get(
                '/api/tasks/cron/dispatch-reminders/?token=super-secret-cron-token-2026'
            )
            self.assertEqual(ok_qs.status_code, 200)
            self.assertTrue(ok_qs.data['ok'])
            self.assertEqual(ok_qs.data['reminders_sent'], 0)
            self.assertEqual(ok_qs.data['escalations_sent'], 0)
            self.assertEqual(mock_wp2.call_count, 0)

        # Valid via Authorization: Bearer <secret> (POST) with a new due urgent task + personal task
        PersonalTask.objects.create(
            owner_key=self.worker_key,
            title='تذكير عبر Bearer',
            due_at=now - timedelta(seconds=20),
        )
        urgent_task = DelegatedTask.objects.create(
            title='مهمة عاجلة من أمس',
            created_by=self.sudo_user,
            created_by_key=self.sudo_key,
            created_by_name=self.sudo_user.real_name,
            assignee=self.worker,
            assignee_key=self.worker_key,
            assignee_name=self.worker.real_name,
            urgency_mode=TASK_URGENCY_URGENT,
        )
        DelegatedTask.objects.filter(pk=urgent_task.pk).update(
            created_at=now - timedelta(days=1, hours=3),
        )
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp3:
            ok_bearer = self.client.post(
                '/api/tasks/cron/dispatch-reminders/',
                {},
                format='json',
                HTTP_AUTHORIZATION='Bearer super-secret-cron-token-2026',
            )
            self.assertEqual(ok_bearer.status_code, 200)
            self.assertTrue(ok_bearer.data['ok'])
            self.assertEqual(ok_bearer.data['reminders_sent'], 1)
            self.assertEqual(ok_bearer.data['escalations_sent'], 1)
            self.assertEqual(mock_wp3.call_count, 2)
