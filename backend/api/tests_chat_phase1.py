import io
from datetime import timedelta
from unittest.mock import MagicMock, patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    CHAT_DELETED_PLACEHOLDER,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    ChatRing,
    RANK_LEVEL_TWO,
    RANK_LEVEL_THREE,
    Role,
    UserPresence,
    UserProfile,
    chat_user_key,
    purge_expired_deleted_chat_messages,
)
from .services import ensure_initial_seed
from .storage_r2 import reset_client

R2_TEST_SETTINGS = {
    'R2_ACCOUNT_ID': 'test-account',
    'R2_ACCESS_KEY_ID': 'test-key',
    'R2_SECRET_ACCESS_KEY': 'test-secret',
    'R2_BUCKET_NAME': 'test-bucket',
    'R2_PUBLIC_BASE_URL': 'https://cdn.example.com',
    'R2_ENDPOINT_URL': 'https://test-account.r2.cloudflarestorage.com',
    'R2_REGION': 'auto',
}


def _make_png_bytes(width=64, height=64) -> bytes:
    img = Image.new('RGB', (width, height), (40, 120, 210))
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue()


class ChatPhase1Tests(TestCase):
    def setUp(self):
        ensure_initial_seed()
        reset_client()

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-chat-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.role_mgr = Role.objects.create(
            name='مشرف شات 1',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'send_internal_messages': True},
        )
        self.role_staff = Role.objects.create(
            name='موظف شات 2',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={},
        )

        self.alice = UserProfile.objects.create(
            username='chat_alice',
            real_name='أليس محمد',
            role=self.role_mgr,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-chat-alice',
        )
        self.bob = UserProfile.objects.create(
            username='chat_bob',
            real_name='بوب حسن',
            role=self.role_staff,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-chat-bob',
        )
        self.charlie = UserProfile.objects.create(
            username='chat_charlie',
            real_name='تشارلي علي',
            role=self.role_staff,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-chat-charlie',
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return client

    def test_direct_conversation_and_group_member_management(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        charlie_client = self._client_for(self.charlie)

        # Direct conversation creation is idempotent
        res1 = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.bob)},
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        conv_id = res1.data['id']
        self.assertEqual(res1.data['conversation_type'], 'direct')
        self.assertEqual(res1.data['members_count'], 2)

        res2 = bob_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.alice)},
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertEqual(res2.data['id'], conv_id)

        # Normal user cannot start a direct chat with sudo
        res_sudo = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.sudo_user)},
            format='json',
        )
        self.assertEqual(res_sudo.status_code, status.HTTP_400_BAD_REQUEST)

        # Create group with Alice + Bob
        grp_res = alice_client.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': 'فريق خط الإنتاج',
                'member_ids': [chat_user_key(self.bob)],
            },
            format='json',
        )
        self.assertEqual(grp_res.status_code, status.HTTP_201_CREATED)
        grp_id = grp_res.data['id']
        self.assertEqual(grp_res.data['title'], 'فريق خط الإنتاج')
        self.assertEqual(grp_res.data['members_count'], 2)

        # Add Charlie to group
        add_res = alice_client.post(
            f'/api/chat/conversations/{grp_id}/members/',
            {'user_id': chat_user_key(self.charlie)},
            format='json',
        )
        self.assertEqual(add_res.status_code, status.HTTP_200_OK)
        self.assertEqual(add_res.data['members_count'], 3)
        self.assertEqual(add_res.data['added_count'], 1)

        # Non-admin (Bob) cannot remove Charlie
        bad_rm = bob_client.delete(
            f'/api/chat/conversations/{grp_id}/members/{chat_user_key(self.charlie)}/',
        )
        self.assertEqual(bad_rm.status_code, status.HTTP_403_FORBIDDEN)

        # Charlie leaves the group voluntarily
        leave_res = charlie_client.post(f'/api/chat/conversations/{grp_id}/leave/', format='json')
        self.assertEqual(leave_res.status_code, status.HTTP_200_OK)
        self.assertEqual(leave_res.data['members_count'], 2)

        # Admin (Alice) removes Bob
        rm_res = alice_client.delete(
            f'/api/chat/conversations/{grp_id}/members/{chat_user_key(self.bob)}/',
        )
        self.assertEqual(rm_res.status_code, status.HTTP_200_OK)
        self.assertEqual(rm_res.data['members_count'], 1)

    def test_send_text_image_voice_and_reject_over_120s_voice(self):
        alice_client = self._client_for(self.alice)
        conv_res = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.bob)},
            format='json',
        )
        conv_id = conv_res.data['id']

        # 1. Text message
        txt_res = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {'message_type': 'text', 'content': 'صباح الخير يا فريق الإنتاج'},
            format='json',
        )
        self.assertEqual(txt_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(txt_res.data['message_type'], 'text')

        # 2. Image upload + send (local fallback works cleanly without R2 config)
        png_file = SimpleUploadedFile('shot.png', _make_png_bytes(), content_type='image/png')
        img_up = alice_client.post(
            '/api/chat/upload-media/',
            {'file': png_file, 'media_type': 'image'},
            format='multipart',
        )
        self.assertEqual(img_up.status_code, status.HTTP_201_CREATED)
        self.assertTrue(img_up.data['media_url'])
        self.assertTrue(img_up.data['media_storage_key'])

        img_msg = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {
                'message_type': 'image',
                'content': 'صورة الموديل',
                'media_url': img_up.data['media_url'],
                'media_storage_key': img_up.data['media_storage_key'],
            },
            format='json',
        )
        self.assertEqual(img_msg.status_code, status.HTTP_201_CREATED)
        self.assertEqual(img_msg.data['message_type'], 'image')

        # 3. Valid voice upload (<= 120s) + send
        audio_file = SimpleUploadedFile('note.webm', b'\x1a\x45\xdf\xa3fake-webm-audio', content_type='audio/webm;codecs=opus')
        aud_up = alice_client.post(
            '/api/chat/upload-media/',
            {'file': audio_file, 'media_type': 'voice', 'audio_duration_seconds': 95},
            format='multipart',
        )
        self.assertEqual(aud_up.status_code, status.HTTP_201_CREATED)

        voice_msg = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {
                'message_type': 'voice',
                'media_url': aud_up.data['media_url'],
                'media_storage_key': aud_up.data['media_storage_key'],
                'audio_duration_seconds': 120,
            },
            format='json',
        )
        self.assertEqual(voice_msg.status_code, status.HTTP_201_CREATED)
        self.assertEqual(voice_msg.data['audio_duration_seconds'], 120)

        # 4. Reject voice > 120s on upload AND on message send (400)
        long_audio = SimpleUploadedFile('long.webm', b'\x1a\x45\xdf\xa3fake-long', content_type='audio/webm')
        bad_up = alice_client.post(
            '/api/chat/upload-media/',
            {'file': long_audio, 'media_type': 'voice', 'audio_duration_seconds': 121},
            format='multipart',
        )
        self.assertEqual(bad_up.status_code, status.HTTP_400_BAD_REQUEST)

        bad_voice = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {
                'message_type': 'voice',
                'media_url': aud_up.data['media_url'],
                'media_storage_key': aud_up.data['media_storage_key'],
                'audio_duration_seconds': 121,
            },
            format='json',
        )
        self.assertEqual(bad_voice.status_code, status.HTTP_400_BAD_REQUEST)

    def test_pulse_unread_presence_typing_and_rings(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)

        conv_res = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.bob)},
            format='json',
        )
        conv_id = conv_res.data['id']

        # Alice sends 2 messages to Bob
        m1 = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {'message_type': 'text', 'content': 'رسالة 1'},
            format='json',
        )
        m2 = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {'message_type': 'text', 'content': 'رسالة 2'},
            format='json',
        )
        self.assertEqual(m1.status_code, status.HTTP_201_CREATED)
        self.assertEqual(m2.status_code, status.HTTP_201_CREATED)

        # Alice starts recording
        typ_res = alice_client.post(
            '/api/chat/typing/',
            {'conversation_id': conv_id, 'mode': 'recording'},
            format='json',
        )
        self.assertEqual(typ_res.status_code, status.HTTP_200_OK)

        # Alice rings Bob
        ring_res = alice_client.post(
            '/api/chat/ring/',
            {'target_user_id': chat_user_key(self.bob)},
            format='json',
        )
        self.assertEqual(ring_res.status_code, status.HTTP_201_CREATED)
        ring_id = ring_res.data['id']

        # Cooldown 30s enforced -> 429 with retry_after_seconds
        ring_again = alice_client.post(
            '/api/chat/ring/',
            {'conversation_id': conv_id},
            format='json',
        )
        self.assertEqual(ring_again.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertGreaterEqual(ring_again.data['retry_after_seconds'], 1)
        self.assertLessEqual(ring_again.data['retry_after_seconds'], 30)

        # Bob calls pulse -> sees 2 unread, Alice online, Alice recording, and active ring
        pulse_res = bob_client.get('/api/chat/pulse/')
        self.assertEqual(pulse_res.status_code, status.HTTP_200_OK)
        self.assertEqual(pulse_res.data['total_unread_count'], 2)
        self.assertEqual(pulse_res.data['per_conversation_unread'][str(conv_id)], 2)
        self.assertEqual(pulse_res.data['latest_message_id'], m2.data['id'])
        self.assertIn(chat_user_key(self.alice), pulse_res.data['online_user_keys'])
        self.assertIn(str(conv_id), pulse_res.data['typing_map'])
        self.assertEqual(pulse_res.data['typing_map'][str(conv_id)][0]['mode'], 'recording')
        self.assertEqual(len(pulse_res.data['incoming_rings']), 1)
        self.assertEqual(pulse_res.data['incoming_rings'][0]['id'], ring_id)

        # Charlie cannot dismiss Bob's ring (403)
        charlie_client = self._client_for(self.charlie)
        bad_dismiss = charlie_client.post(f'/api/chat/ring/{ring_id}/dismiss/', format='json')
        self.assertEqual(bad_dismiss.status_code, status.HTTP_403_FORBIDDEN)

        # Bob dismisses ring & marks conversation read
        dismiss_res = bob_client.post(f'/api/chat/ring/{ring_id}/dismiss/', format='json')
        self.assertEqual(dismiss_res.status_code, status.HTTP_200_OK)
        self.assertTrue(dismiss_res.data['is_dismissed'])

        read_res = bob_client.post(f'/api/chat/conversations/{conv_id}/mark-read/', format='json')
        self.assertEqual(read_res.status_code, status.HTTP_200_OK)
        self.assertEqual(read_res.data['total_unread_count'], 0)

        # Pulse now reports 0 unread & 0 incoming rings
        pulse_after = bob_client.get('/api/chat/pulse/')
        self.assertEqual(pulse_after.data['total_unread_count'], 0)
        self.assertEqual(len(pulse_after.data['incoming_rings']), 0)

    @override_settings(**R2_TEST_SETTINGS)
    def test_delete_policy_2h_48h_soft_delete_sudo_audit_and_r2_purge(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        sudo_client = self._client_for(self.sudo_user)

        conv_res = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.bob)},
            format='json',
        )
        conv_id = conv_res.data['id']

        # Create a message with image media URL and storage key
        secret_text = 'نص سري جداً للمراجعة'
        secret_url = 'https://cdn.example.com/chat_images/2026/12/secret.jpg'
        secret_key = 'chat_images/2026/12/secret.jpg'

        msg_res = alice_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {
                'message_type': 'image',
                'content': secret_text,
                'media_url': secret_url,
                'media_storage_key': secret_key,
            },
            format='json',
        )
        self.assertEqual(msg_res.status_code, status.HTTP_201_CREATED)
        msg_id = msg_res.data['id']

        # Another message from Alice that is older than 2 hours
        old_msg = ChatMessage.objects.create(
            conversation_id=conv_id,
            sender=self.alice,
            sender_key=chat_user_key(self.alice),
            sender_name=self.alice.real_name,
            message_type='text',
            content='رسالة قديمة مر عليها أكثر من ساعتين',
        )
        ChatMessage.objects.filter(pk=old_msg.pk).update(
            created_at=timezone.now() - timedelta(hours=2, minutes=5)
        )

        # 1. Owner cannot delete message older than 2 hours -> 403
        expired_del = alice_client.delete(f'/api/chat/messages/{old_msg.pk}/')
        self.assertEqual(expired_del.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn('ساعتين', str(expired_del.data.get('detail', '')))

        # 2. Bob cannot delete Alice's message -> 403
        bob_del = bob_client.delete(f'/api/chat/messages/{msg_id}/')
        self.assertEqual(bob_del.status_code, status.HTTP_403_FORBIDDEN)

        # 3. Alice deletes her recent message within 2 hours -> Soft Delete (48h retention)
        del_res = alice_client.delete(f'/api/chat/messages/{msg_id}/')
        self.assertEqual(del_res.status_code, status.HTTP_200_OK)
        self.assertTrue(del_res.data['is_deleted'])
        self.assertEqual(del_res.data['content'], CHAT_DELETED_PLACEHOLDER)
        self.assertEqual(del_res.data['media_url'], '')

        db_msg = ChatMessage.objects.get(pk=msg_id)
        self.assertTrue(db_msg.is_deleted)
        self.assertIsNotNone(db_msg.deleted_at)
        self.assertIsNotNone(db_msg.purge_after)
        delta_hours = (db_msg.purge_after - db_msg.deleted_at).total_seconds() / 3600.0
        self.assertAlmostEqual(delta_hours, 48.0, places=1)

        # 4. Privacy check: normal user GET messages NEVER receives secret text or media_url in JSON
        bob_msgs = bob_client.get(f'/api/chat/conversations/{conv_id}/messages/')
        self.assertEqual(bob_msgs.status_code, status.HTTP_200_OK)
        raw_json = str(bob_msgs.content, 'utf-8')
        self.assertNotIn(secret_text, raw_json)
        self.assertNotIn(secret_url, raw_json)
        self.assertNotIn(secret_key, raw_json)
        deleted_item = next(m for m in bob_msgs.data['messages'] if m['id'] == msg_id)
        self.assertEqual(deleted_item['content'], CHAT_DELETED_PLACEHOLDER)
        self.assertEqual(deleted_item['media_url'], '')

        # 5. Non-Sudo cannot access deleted-audit -> 403
        bob_audit = bob_client.get('/api/chat/deleted-audit/')
        self.assertEqual(bob_audit.status_code, status.HTTP_403_FORBIDDEN)

        # 6. Sudo CAN see full deleted message & media_url via deleted-audit within 48h
        sudo_audit = sudo_client.get('/api/chat/deleted-audit/')
        self.assertEqual(sudo_audit.status_code, status.HTTP_200_OK)
        audit_item = next(
            (m for m in sudo_audit.data['deleted_messages'] if m['id'] == msg_id),
            None,
        )
        self.assertIsNotNone(audit_item)
        self.assertEqual(audit_item['original_content'], secret_text)
        self.assertEqual(audit_item['media_url'], secret_url)
        self.assertEqual(audit_item['media_storage_key'], secret_key)

        # 7. Sudo CAN delete Alice's >2h old message anytime
        sudo_del_old = sudo_client.delete(f'/api/chat/messages/{old_msg.pk}/')
        self.assertEqual(sudo_del_old.status_code, status.HTTP_200_OK)

        # 8. Purge after 48 hours deletes DB row AND deletes file from R2
        ChatMessage.objects.filter(pk=msg_id).update(
            purge_after=timezone.now() - timedelta(minutes=1)
        )
        mock_s3 = MagicMock()
        with patch('api.storage_r2.get_client', return_value=mock_s3):
            result = purge_expired_deleted_chat_messages()

        self.assertEqual(result['purged_count'], 1)
        self.assertEqual(result['media_deleted_count'], 1)
        self.assertFalse(ChatMessage.objects.filter(pk=msg_id).exists())
        mock_s3.delete_object.assert_called_once_with(Bucket='test-bucket', Key=secret_key)

    def test_sudo_full_endpoint_compatibility(self):
        sudo_client = self._client_for(self.sudo_user)
        alice_client = self._client_for(self.alice)

        # Contacts & pulse for Sudo
        c_res = sudo_client.get('/api/chat/contacts/')
        self.assertEqual(c_res.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(c_res.data['contacts']), 3)

        p_res = sudo_client.get('/api/chat/pulse/')
        self.assertEqual(p_res.status_code, status.HTTP_200_OK)

        # Sudo is hidden from regular user's online_user_keys
        alice_pulse = alice_client.get('/api/chat/pulse/')
        self.assertEqual(alice_pulse.status_code, status.HTTP_200_OK)
        self.assertNotIn(chat_user_key(self.sudo_user), alice_pulse.data['online_user_keys'])

        # Sudo starts direct chat, sends message, rings Alice, and hard-deletes a message
        conv_res = sudo_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.alice)},
            format='json',
        )
        self.assertEqual(conv_res.status_code, status.HTTP_201_CREATED)
        conv_id = conv_res.data['id']

        msg_res = sudo_client.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {'message_type': 'text', 'content': 'تعليمات عاجلة من الإدارة'},
            format='json',
        )
        self.assertEqual(msg_res.status_code, status.HTTP_201_CREATED)

        ring_res = sudo_client.post('/api/chat/ring/', {'conversation_id': conv_id}, format='json')
        self.assertEqual(ring_res.status_code, status.HTTP_201_CREATED)

        # Sudo hard_delete=true permanently removes message
        hd_res = sudo_client.delete(f"/api/chat/messages/{msg_res.data['id']}/?hard_delete=true")
        self.assertEqual(hd_res.status_code, status.HTTP_200_OK)
        self.assertTrue(hd_res.data['hard_deleted'])
        self.assertFalse(ChatMessage.objects.filter(pk=msg_res.data['id']).exists())

    @override_settings(**R2_TEST_SETTINGS)
    def test_r2_upload_and_group_unread_and_typing_expiry(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        charlie_client = self._client_for(self.charlie)

        # Mock R2 put_object for image + voice upload
        mock_s3 = MagicMock()
        with patch('api.storage_r2.get_client', return_value=mock_s3):
            img_file = SimpleUploadedFile('pic.png', _make_png_bytes(), content_type='image/png')
            img_res = alice_client.post(
                '/api/chat/upload-media/',
                {'file': img_file, 'media_type': 'image'},
                format='multipart',
            )
            self.assertEqual(img_res.status_code, status.HTTP_201_CREATED)
            self.assertTrue(img_res.data['media_url'].startswith('https://cdn.example.com/chat_images/'))

            aud_file = SimpleUploadedFile('voice.ogg', b'OggS-fake-audio', content_type='audio/ogg')
            aud_res = alice_client.post(
                '/api/chat/upload-media/',
                {'file': aud_file, 'media_type': 'voice', 'audio_duration_seconds': 45},
                format='multipart',
            )
            self.assertEqual(aud_res.status_code, status.HTTP_201_CREATED)
            self.assertTrue(aud_res.data['media_url'].startswith('https://cdn.example.com/chat_voice/'))
            self.assertEqual(mock_s3.put_object.call_count, 2)

        # Group unread count across multiple members + typing expiration (>6s)
        grp = alice_client.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': 'جروب الجودة',
                'member_ids': [chat_user_key(self.bob), chat_user_key(self.charlie)],
            },
            format='json',
        )
        grp_id = grp.data['id']
        alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'text', 'content': 'تنبيه هام للجروب'},
            format='json',
        )

        # Both Bob and Charlie see 1 unread; Alice sees 0 unread
        self.assertEqual(alice_client.get('/api/chat/pulse/').data['total_unread_count'], 0)
        self.assertEqual(bob_client.get('/api/chat/pulse/').data['total_unread_count'], 1)
        self.assertEqual(charlie_client.get('/api/chat/pulse/').data['total_unread_count'], 1)

        # Typing indicator expires after 6 seconds
        alice_client.post('/api/chat/typing/', {'conversation_id': grp_id, 'mode': 'typing'}, format='json')
        UserPresence.objects.filter(user_key=chat_user_key(self.alice)).update(
            typing_updated_at=timezone.now() - timedelta(seconds=10)
        )
        bob_pulse = bob_client.get('/api/chat/pulse/')
        self.assertNotIn(str(grp_id), bob_pulse.data['typing_map'])
