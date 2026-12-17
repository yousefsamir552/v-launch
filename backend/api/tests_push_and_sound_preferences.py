import base64
from datetime import timedelta
from io import StringIO
import json
from types import SimpleNamespace
from unittest.mock import patch

from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from .models import (
    ChatConversation,
    ChatMembership,
    DelegatedTask,
    Role,
    UserNotificationPreference,
    UserProfile,
    WebPushConfig,
    WebPushSubscription,
)
from .models_chat import CHAT_CONVERSATION_TYPE_GROUP
from .models_tasks import TASK_URGENCY_URGENT, task_user_key
from .services_push import WebPushException, send_push_to_owner
from .services_tasks import process_task_escalations


class WebPushAndSoundPreferencesTests(TestCase):
    def setUp(self):
        self.client = APIClient()

        self.sudo_role = Role.objects.create(
            name='مدير النظام الأعلى',
            rank_level=0,
            permissions_json={'tasks_personal': True, 'tasks_delegated': True, 'tasks_delegate': True},
        )
        self.sudo_user = UserProfile.objects.create(
            client_id='user-sudo',
            username='sudo',
            real_name='مدير النظام',
            role=self.sudo_role,
            role_title='مدير النظام',
            rank_level=0,
            is_sudo=True,
            auth_token='tok-push-sudo',
            is_active=True,
        )
        self.sudo_user.set_password('123456')
        self.sudo_user.save()

        self.mgr_role = Role.objects.create(
            name='مشرف إنتاج',
            rank_level=1,
            permissions_json={
                'tasks_personal': True,
                'tasks_delegated': True,
                'tasks_delegate': True,
                'tasks_require_approval': True,
                'tasks_automated': True,
            },
        )
        self.manager = UserProfile.objects.create(
            client_id='user-push-mgr',
            username='push_mgr',
            real_name='مدير الإشعارات',
            role=self.mgr_role,
            role_title=self.mgr_role.name,
            rank_level=1,
            auth_token='tok-push-mgr',
            is_active=True,
        )
        self.manager.set_password('123456')
        self.manager.save()

        self.worker_role = Role.objects.create(
            name='موظف تشغيل',
            rank_level=3,
            permissions_json={
                'tasks_personal': True,
                'tasks_delegated': True,
            },
        )
        self.worker = UserProfile.objects.create(
            client_id='user-push-worker',
            username='push_worker',
            real_name='موظف الإشعارات',
            role=self.worker_role,
            role_title=self.worker_role.name,
            rank_level=3,
            auth_token='tok-push-worker',
            is_active=True,
        )
        self.worker.set_password('123456')
        self.worker.save()

    def _auth(self, token):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')

    def test_vapid_auto_generation_and_config_endpoint(self):
        # Unauthenticated request is rejected
        self.client.credentials()
        unauth = self.client.get('/api/push/config/')
        self.assertIn(unauth.status_code, (401, 403))

        # First call auto-provisions WebPushConfig with a valid P-256 uncompressed public key
        self.assertEqual(WebPushConfig.objects.count(), 0)
        self._auth(self.worker.auth_token)
        res = self.client.get('/api/push/config/')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data['enabled'])
        self.assertEqual(res.data['subscribed_count'], 0)
        pub_key = res.data['vapid_public_key']
        self.assertEqual(len(pub_key), 87)
        self.assertTrue(pub_key.startswith('B'))
        raw_pub = base64.urlsafe_b64decode(pub_key + '==')
        self.assertEqual(len(raw_pub), 65)
        self.assertEqual(raw_pub[0], 0x04)

        self.assertEqual(WebPushConfig.objects.count(), 1)
        cfg = WebPushConfig.objects.first()
        self.assertEqual(cfg.public_key, pub_key)
        self.assertEqual(len(cfg.private_key), 43)

        # Second call returns the exact same persisted key (singleton idempotency)
        res2 = self.client.get('/api/push/config/')
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.data['vapid_public_key'], pub_key)
        self.assertEqual(WebPushConfig.objects.count(), 1)

        # Env override takes precedence when configured
        with override_settings(
            VAPID_PUBLIC_KEY='BEnvPublicKeyOverrideExample1234567890',
            VAPID_PRIVATE_KEY='EnvPrivateKeyOverrideExample1234567890',
        ):
            res_env = self.client.get('/api/push/config/')
            self.assertEqual(res_env.status_code, 200)
            self.assertEqual(res_env.data['vapid_public_key'], 'BEnvPublicKeyOverrideExample1234567890')

    def test_generate_vapid_keys_management_command(self):
        out = StringIO()
        call_command('generate_vapid_keys', stdout=out)
        output = out.getvalue()
        self.assertIn('VAPID_PUBLIC_KEY=', output)
        self.assertIn('VAPID_PRIVATE_KEY=', output)
        self.assertEqual(WebPushConfig.objects.count(), 1)
        first_pub = WebPushConfig.objects.first().public_key

        out2 = StringIO()
        call_command('generate_vapid_keys', stdout=out2)
        second_pub = WebPushConfig.objects.first().public_key
        self.assertNotEqual(first_pub, second_pub)

    def test_subscribe_unsubscribe_regular_user_and_sudo_with_isolation(self):
        # Regular user subscribes using standard browser PushSubscription JSON shape
        self._auth(self.worker.auth_token)
        sub_res = self.client.post(
            '/api/push/subscribe/',
            {
                'endpoint': 'https://fcm.googleapis.com/fcm/send/worker-dev-1',
                'keys': {'p256dh': 'p256dh-worker-1', 'auth': 'auth-worker-1'},
                'user_agent': 'Chrome Mobile',
            },
            format='json',
        )
        self.assertEqual(sub_res.status_code, 201)
        self.assertEqual(sub_res.data['subscribed_count'], 1)
        self.assertEqual(sub_res.data['owner_key'], task_user_key(self.worker))

        # Sudo subscribes using flat shape
        self._auth(self.sudo_user.auth_token)
        sudo_sub = self.client.post(
            '/api/push/subscribe/',
            {
                'endpoint': 'https://fcm.googleapis.com/fcm/send/sudo-dev-1',
                'p256dh': 'p256dh-sudo-1',
                'auth': 'auth-sudo-1',
            },
            format='json',
        )
        self.assertEqual(sudo_sub.status_code, 201)
        self.assertEqual(sudo_sub.data['owner_key'], 'user-sudo')
        self.assertEqual(sudo_sub.data['subscribed_count'], 1)

        # Isolation: worker cannot deactivate sudo's subscription
        self._auth(self.worker.auth_token)
        cross = self.client.post(
            '/api/push/unsubscribe/',
            {'endpoint': 'https://fcm.googleapis.com/fcm/send/sudo-dev-1'},
            format='json',
        )
        self.assertEqual(cross.status_code, 200)
        self.assertEqual(cross.data['deactivated'], 0)
        self.assertTrue(
            WebPushSubscription.objects.get(
                endpoint='https://fcm.googleapis.com/fcm/send/sudo-dev-1'
            ).is_active
        )

        # Worker deactivates own subscription
        own_unsub = self.client.post(
            '/api/push/unsubscribe/',
            {'endpoint': 'https://fcm.googleapis.com/fcm/send/worker-dev-1'},
            format='json',
        )
        self.assertEqual(own_unsub.status_code, 200)
        self.assertEqual(own_unsub.data['deactivated'], 1)
        self.assertEqual(own_unsub.data['subscribed_count'], 0)

        # Sudo's count remains 1
        self._auth(self.sudo_user.auth_token)
        sudo_cfg = self.client.get('/api/push/config/')
        self.assertEqual(sudo_cfg.data['subscribed_count'], 1)

    def test_notification_preferences_validation_for_user_and_sudo(self):
        # Regular user defaults
        self._auth(self.worker.auth_token)
        get_res = self.client.get('/api/push/preferences/')
        self.assertEqual(get_res.status_code, 200)
        self.assertEqual(get_res.data['chat_sound'], 'double_ping')
        self.assertEqual(get_res.data['task_sound'], 'crystal_chime')
        self.assertEqual(get_res.data['buzz_sound'], 'classic_ring')
        self.assertEqual(get_res.data['volume'], 85)
        self.assertTrue(get_res.data['show_in_app_toasts'])
        self.assertTrue(get_res.data['push_enabled'])

        # Valid PATCH
        patch_res = self.client.patch(
            '/api/push/preferences/',
            {
                'chat_sound': 'sharp_bell',
                'task_sound': 'urgent_alert',
                'buzz_sound': 'silent',
                'volume': 100,
                'show_in_app_toasts': False,
                'push_enabled': True,
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.data['chat_sound'], 'sharp_bell')
        self.assertEqual(patch_res.data['task_sound'], 'urgent_alert')
        self.assertEqual(patch_res.data['buzz_sound'], 'silent')
        self.assertEqual(patch_res.data['volume'], 100)
        self.assertFalse(patch_res.data['show_in_app_toasts'])

        # Invalid volume (>100, <0, bool)
        self.assertEqual(
            self.client.patch('/api/push/preferences/', {'volume': 101}, format='json').status_code,
            400,
        )
        self.assertEqual(
            self.client.patch('/api/push/preferences/', {'volume': -5}, format='json').status_code,
            400,
        )
        self.assertEqual(
            self.client.patch('/api/push/preferences/', {'volume': True}, format='json').status_code,
            400,
        )
        # Invalid sound key
        self.assertEqual(
            self.client.patch('/api/push/preferences/', {'chat_sound': 'invalid_beep'}, format='json').status_code,
            400,
        )

        # Sudo saves separate independent preferences
        self._auth(self.sudo_user.auth_token)
        sudo_patch = self.client.patch(
            '/api/push/preferences/',
            {'chat_sound': 'crystal_chime', 'volume': 60, 'push_enabled': False},
            format='json',
        )
        self.assertEqual(sudo_patch.status_code, 200)
        self.assertEqual(sudo_patch.data['owner_key'], 'user-sudo')
        self.assertEqual(sudo_patch.data['volume'], 60)
        self.assertFalse(sudo_patch.data['push_enabled'])

        # Worker preferences remain untouched
        self._auth(self.worker.auth_token)
        check_worker = self.client.get('/api/push/preferences/')
        self.assertEqual(check_worker.data['volume'], 100)
        self.assertTrue(check_worker.data['push_enabled'])

    def test_send_push_to_owner_payload_push_enabled_and_410_cleanup(self):
        owner_key = task_user_key(self.worker)
        sub_ok = WebPushSubscription.objects.create(
            owner_key=owner_key,
            user=self.worker,
            endpoint='https://push.example.com/sub-ok',
            p256dh='key-ok',
            auth='auth-ok',
            is_active=True,
        )
        sub_gone = WebPushSubscription.objects.create(
            owner_key=owner_key,
            user=self.worker,
            endpoint='https://push.example.com/sub-gone',
            p256dh='key-gone',
            auth='auth-gone',
            is_active=True,
        )

        def fake_webpush(subscription_info, data, vapid_private_key, vapid_claims, **kwargs):
            if subscription_info['endpoint'].endswith('/sub-gone'):
                raise WebPushException('Gone', response=SimpleNamespace(status_code=410))
            return SimpleNamespace(status_code=201)

        with patch('api.services_push.webpush', side_effect=fake_webpush) as mock_wp:
            res = send_push_to_owner(
                owner_key,
                'عنوان الإشعار',
                'تفاصيل الإشعار',
                url='/?tab=tasks',
                tag='test-tag-1',
                category='task',
                require_interaction=True,
                async_dispatch=False,
            )
            self.assertEqual(res['sent'], 1)
            self.assertEqual(res['failed'], 1)
            self.assertEqual(res['deactivated'], 1)
            self.assertEqual(mock_wp.call_count, 2)

            # Inspect payload JSON sent to webpush
            first_kwargs = mock_wp.call_args_list[0].kwargs
            sent_payload = json.loads(first_kwargs['data'])
            self.assertEqual(sent_payload['title'], 'عنوان الإشعار')
            self.assertEqual(sent_payload['body'], 'تفاصيل الإشعار')
            self.assertEqual(sent_payload['url'], '/?tab=tasks')
            self.assertEqual(sent_payload['tag'], 'test-tag-1')
            self.assertEqual(sent_payload['category'], 'task')
            self.assertTrue(sent_payload['requireInteraction'])
            self.assertTrue(first_kwargs['vapid_claims']['sub'].startswith('mailto:'))

        sub_ok.refresh_from_db()
        sub_gone.refresh_from_db()
        self.assertTrue(sub_ok.is_active)
        self.assertIsNotNone(sub_ok.last_used_at)
        self.assertFalse(sub_gone.is_active)

        # Respects push_enabled=False
        UserNotificationPreference.objects.update_or_create(
            owner_key=owner_key,
            defaults={'push_enabled': False},
        )
        with patch('api.services_push.webpush') as mock_wp_disabled:
            res_disabled = send_push_to_owner(
                owner_key,
                'لن يُرسل',
                'معطّل',
                async_dispatch=False,
            )
            self.assertEqual(res_disabled['sent'], 0)
            self.assertEqual(mock_wp_disabled.call_count, 0)

        # POST /api/push/test/ works immediately and returns { sent, failed }
        self._auth(self.worker.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_test:
            test_res = self.client.post('/api/push/test/', {}, format='json')
            self.assertEqual(test_res.status_code, 200)
            self.assertEqual(test_res.data['sent'], 1)
            self.assertEqual(test_res.data['failed'], 0)
            self.assertEqual(mock_test.call_count, 1)

    def test_delegated_task_escalation_chat_and_buzz_triggers_never_break_requests(self):
        worker_key = task_user_key(self.worker)
        mgr_key = task_user_key(self.manager)

        WebPushSubscription.objects.create(
            owner_key=worker_key,
            user=self.worker,
            endpoint='https://push.example.com/worker-trigger',
            p256dh='k-w',
            auth='a-w',
            is_active=True,
        )
        WebPushSubscription.objects.create(
            owner_key=mgr_key,
            user=self.manager,
            endpoint='https://push.example.com/mgr-trigger',
            p256dh='k-m',
            auth='a-m',
            is_active=True,
        )

        # 1) Creating a delegated task triggers push AND succeeds even if webpush raises RuntimeError
        self._auth(self.manager.auth_token)
        with patch('api.services_push.webpush', side_effect=RuntimeError('push provider down')) as mock_fail:
            create_res = self.client.post(
                '/api/tasks/delegated/',
                {
                    'title': 'فحص عينة الطباعة',
                    'assignee_id': self.worker.client_id,
                    'urgency_mode': TASK_URGENCY_URGENT,
                    'requires_manager_approval': True,
                },
                format='json',
            )
            self.assertEqual(create_res.status_code, 201)
            self.assertEqual(mock_fail.call_count, 1)
            payload = json.loads(mock_fail.call_args.kwargs['data'])
            self.assertEqual(payload['url'], '/?tab=tasks')
            self.assertEqual(payload['category'], 'task')
            self.assertTrue(payload['requireInteraction'])

        task_id = create_res.data['id']

        # 2) Automated escalation sends push with requireInteraction=True to delegator
        yesterday = timezone.now() - timedelta(days=1, hours=2)
        DelegatedTask.objects.filter(pk=task_id).update(created_at=yesterday, escalated_at=None)
        with patch('api.services_push.webpush', side_effect=RuntimeError('network blip')) as mock_esc:
            esc = process_task_escalations()
            self.assertEqual(esc['escalated_count'], 1)
            self.assertEqual(mock_esc.call_count, 1)
            esc_payload = json.loads(mock_esc.call_args.kwargs['data'])
            self.assertEqual(esc_payload['url'], '/?tab=tasks')
            self.assertTrue(esc_payload['requireInteraction'])

        # 3) Assignee completes (pending approval) -> push to delegator; Manager approves -> push to assignee
        self._auth(self.worker.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_comp:
            comp_res = self.client.post(f'/api/tasks/delegated/{task_id}/complete/', {'completion_note': 'تم'}, format='json')
            self.assertEqual(comp_res.status_code, 200)
            self.assertEqual(mock_comp.call_count, 1)

        self._auth(self.manager.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_appr:
            appr_res = self.client.post(f'/api/tasks/delegated/{task_id}/approve/', {}, format='json')
            self.assertEqual(appr_res.status_code, 200)
            self.assertEqual(mock_appr.call_count, 1)

        # 4) Chat message respects mute unless @mentioned
        conv = ChatConversation.objects.create(
            conversation_type=CHAT_CONVERSATION_TYPE_GROUP,
            title='فريق الإنتاج',
            created_by=self.manager,
            created_by_key=mgr_key,
        )
        ChatMembership.objects.create(conversation=conv, user=self.manager, user_key=mgr_key, user_name=self.manager.real_name)
        worker_mem = ChatMembership.objects.create(
            conversation=conv,
            user=self.worker,
            user_key=worker_key,
            user_name=self.worker.real_name,
            is_muted=True,
        )

        self._auth(self.manager.auth_token)
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_muted:
            msg_res = self.client.post(
                f'/api/chat/conversations/{conv.pk}/messages/',
                {'message_type': 'text', 'content': 'رسالة عادية في غرفة مكتومة'},
                format='json',
            )
            self.assertEqual(msg_res.status_code, 201)
            self.assertEqual(mock_muted.call_count, 0)

        # @mention breaks mute and dispatches push
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_mention:
            mention_res = self.client.post(
                f'/api/chat/conversations/{conv.pk}/messages/',
                {
                    'message_type': 'text',
                    'content': 'تحديث مهم @all',
                    'mentions_all': True,
                },
                format='json',
            )
            self.assertEqual(mention_res.status_code, 201)
            self.assertEqual(mock_mention.call_count, 1)
            mention_payload = json.loads(mock_mention.call_args.kwargs['data'])
            self.assertEqual(mention_payload['category'], 'chat')
            self.assertEqual(mention_payload['url'], f'/?chat={conv.pk}')

        # Unmuting allows normal chat push
        worker_mem.is_muted = False
        worker_mem.save(update_fields=['is_muted'])
        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_unmuted:
            normal_res = self.client.post(
                f'/api/chat/conversations/{conv.pk}/messages/',
                {'message_type': 'text', 'content': 'مساء الخير'},
                format='json',
            )
            self.assertEqual(normal_res.status_code, 201)
            self.assertEqual(mock_unmuted.call_count, 1)

        # 5) Chat Buzz sends high-priority push (category='buzz', requireInteraction=True) and never breaks on error
        with patch('api.services_push.webpush', side_effect=RuntimeError('buzz push failure')) as mock_buzz:
            ring_res = self.client.post(
                '/api/chat/ring/',
                {'target_user_id': self.worker.client_id},
                format='json',
            )
            self.assertEqual(ring_res.status_code, 201)
            self.assertEqual(mock_buzz.call_count, 1)
            buzz_payload = json.loads(mock_buzz.call_args.kwargs['data'])
            self.assertEqual(buzz_payload['category'], 'buzz')
            self.assertTrue(buzz_payload['requireInteraction'])
