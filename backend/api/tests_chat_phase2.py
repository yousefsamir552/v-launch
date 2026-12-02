from datetime import timedelta
from unittest.mock import MagicMock, patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    CHAT_DELETED_PLACEHOLDER,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    ChatMessageAck,
    ChatMessageReaction,
    ChatSavedMessage,
    FactoryBrand,
    ModelItem,
    RANK_LEVEL_TWO,
    RANK_LEVEL_THREE,
    Role,
    UserProfile,
    chat_user_key,
    purge_expired_deleted_chat_messages,
)
from .serializers import get_ext_id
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


class ChatPhase2Tests(TestCase):
    def setUp(self):
        ensure_initial_seed()
        reset_client()

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-chat2-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.role_mgr = Role.objects.create(
            name='مشرف شات مرحلة 2',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={'send_internal_messages': True, 'design_view': True},
        )
        self.role_staff = Role.objects.create(
            name='موظف شات مرحلة 2',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={},
        )

        self.alice = UserProfile.objects.create(
            username='p2_alice',
            real_name='أليس أحمد',
            role=self.role_mgr,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-chat2-alice',
        )
        self.bob = UserProfile.objects.create(
            username='p2_bob',
            real_name='بوب محمود',
            role=self.role_staff,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-chat2-bob',
        )
        self.charlie = UserProfile.objects.create(
            username='p2_charlie',
            real_name='تشارلي سعيد',
            role=self.role_staff,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-chat2-charlie',
        )
        self.dave = UserProfile.objects.create(
            username='p2_dave',
            real_name='ديف حسن',
            role=self.role_staff,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-chat2-dave',
        )

        self.factory = FactoryBrand.objects.create(name='مصنع النور للملابس')
        self.model_item = ModelItem.objects.create(
            model_code='MOD-2026-99',
            model_type='ترنج أطفال',
            factory=self.factory,
            status='في القص',
            design_notes='خامة قطن 100% مع طباعة صدر',
            image='https://cdn.example.com/models/mod99.jpg',
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return client

    def _create_group(self, creator_client, title, members):
        res = creator_client.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': title,
                'member_ids': [chat_user_key(u) for u in members],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        return res.data['id']

    def test_read_receipts_single_and_group(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        charlie_client = self._client_for(self.charlie)

        grp_id = self._create_group(alice_client, 'جروب خط القص', [self.bob, self.charlie])

        sent = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'text', 'content': 'ابدأوا قص موديل اليوم'},
            format='json',
        )
        self.assertEqual(sent.status_code, status.HTTP_201_CREATED)
        msg_id = sent.data['id']
        self.assertEqual(sent.data['read_by_count'], 0)
        self.assertFalse(sent.data['is_read_by_all'])
        self.assertEqual(sent.data['read_by_names'], [])

        # Bob marks read -> 1 / 2 read, not read by all
        bob_client.post(f'/api/chat/conversations/{grp_id}/mark-read/', format='json')
        res1 = alice_client.get(f'/api/chat/conversations/{grp_id}/messages/')
        msg_data = next(m for m in res1.data['messages'] if m['id'] == msg_id)
        self.assertEqual(msg_data['read_by_count'], 1)
        self.assertFalse(msg_data['is_read_by_all'])
        self.assertIn(self.bob.real_name, msg_data['read_by_names'])

        # Charlie marks read -> 2 / 2 read, is_read_by_all == True
        charlie_client.post(f'/api/chat/conversations/{grp_id}/mark-read/', format='json')
        res2 = alice_client.get(f'/api/chat/conversations/{grp_id}/messages/')
        msg_data2 = next(m for m in res2.data['messages'] if m['id'] == msg_id)
        self.assertEqual(msg_data2['read_by_count'], 2)
        self.assertTrue(msg_data2['is_read_by_all'])
        self.assertIn(self.bob.real_name, msg_data2['read_by_names'])
        self.assertIn(self.charlie.real_name, msg_data2['read_by_names'])

    @override_settings(**R2_TEST_SETTINGS)
    def test_model_card_reply_forward_and_r2_shared_media_protection(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        dave_client = self._client_for(self.dave)

        conv1 = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.bob)},
            format='json',
        ).data['id']
        conv2 = alice_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.charlie)},
            format='json',
        ).data['id']
        # A conversation Alice is NOT part of (Bob <-> Dave)
        conv_other = bob_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.dave)},
            format='json',
        ).data['id']

        # 1. Send model_card message
        mc_res = alice_client.post(
            f'/api/chat/conversations/{conv1}/messages/',
            {
                'message_type': 'model_card',
                'attached_model_id': get_ext_id(self.model_item),
                'content': 'راجعوا المقاسات قبل القص',
            },
            format='json',
        )
        self.assertEqual(mc_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(mc_res.data['message_type'], 'model_card')
        snap = mc_res.data['attached_model_snapshot']
        self.assertIsNotNone(snap)
        self.assertEqual(snap['model_code'], 'MOD-2026-99')
        self.assertEqual(snap['factory_name'], 'مصنع النور للملابس')
        self.assertEqual(snap['status'], 'في القص')
        self.assertEqual(snap['image'], 'https://cdn.example.com/models/mod99.jpg')
        mc_id = mc_res.data['id']

        # 2. Reply to model_card message
        rep_res = bob_client.post(
            f'/api/chat/conversations/{conv1}/messages/',
            {
                'message_type': 'text',
                'content': 'تمت المراجعة والمقاسات مضبوطة',
                'reply_to_id': mc_id,
            },
            format='json',
        )
        self.assertEqual(rep_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(rep_res.data['reply_to_id'], mc_id)
        self.assertEqual(rep_res.data['reply_to']['id'], mc_id)
        self.assertIn('MOD-2026-99', rep_res.data['reply_to']['preview'])

        # 3. Send image message with R2 key & forward to conv2
        shared_key = 'chat_images/2026/12/shared_fabric.jpg'
        shared_url = 'https://cdn.example.com/chat_images/2026/12/shared_fabric.jpg'
        img_res = alice_client.post(
            f'/api/chat/conversations/{conv1}/messages/',
            {
                'message_type': 'image',
                'content': 'عينة القماش المعتمدة',
                'media_url': shared_url,
                'media_storage_key': shared_key,
            },
            format='json',
        )
        self.assertEqual(img_res.status_code, status.HTTP_201_CREATED)
        img_id = img_res.data['id']

        # Cannot forward into conversation user is not a member of -> 403
        bad_fwd = alice_client.post(
            f'/api/chat/messages/{img_id}/forward/',
            {'target_conversation_ids': [conv_other]},
            format='json',
        )
        self.assertEqual(bad_fwd.status_code, status.HTTP_403_FORBIDDEN)

        # Dave (not a member of conv1) cannot forward img_id -> 403
        dave_fwd = dave_client.post(
            f'/api/chat/messages/{img_id}/forward/',
            {'target_conversation_ids': [conv_other]},
            format='json',
        )
        self.assertEqual(dave_fwd.status_code, status.HTTP_403_FORBIDDEN)

        # Valid forward by Alice to conv2 (shares same R2 key without re-upload)
        fwd_res = alice_client.post(
            f'/api/chat/messages/{img_id}/forward/',
            {'target_conversation_ids': [conv2]},
            format='json',
        )
        self.assertEqual(fwd_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(fwd_res.data['forwarded_count'], 1)
        fwd_msg_id = fwd_res.data['forwarded_messages'][0]['id']
        self.assertTrue(fwd_res.data['forwarded_messages'][0]['is_forwarded'])
        self.assertEqual(fwd_res.data['forwarded_messages'][0]['media_url'], shared_url)

        fwd_db = ChatMessage.objects.get(pk=fwd_msg_id)
        self.assertEqual(fwd_db.media_storage_key, shared_key)

        # 4. Soft-delete original image message and expire its 48h purge window
        del_res = alice_client.delete(f'/api/chat/messages/{img_id}/')
        self.assertEqual(del_res.status_code, status.HTTP_200_OK)

        # Cannot forward a deleted message -> 400
        del_fwd = alice_client.post(
            f'/api/chat/messages/{img_id}/forward/',
            {'target_conversation_ids': [conv2]},
            format='json',
        )
        self.assertEqual(del_fwd.status_code, status.HTTP_400_BAD_REQUEST)

        # Purge expired original message: DB row deleted, BUT R2 file MUST NOT be deleted because fwd_msg_id still uses it!
        ChatMessage.objects.filter(pk=img_id).update(
            purge_after=timezone.now() - timedelta(minutes=5)
        )
        mock_s3 = MagicMock()
        with patch('api.storage_r2.get_client', return_value=mock_s3):
            res_purge1 = purge_expired_deleted_chat_messages()

        self.assertEqual(res_purge1['purged_count'], 1)
        self.assertEqual(res_purge1['media_deleted_count'], 0)
        self.assertFalse(ChatMessage.objects.filter(pk=img_id).exists())
        self.assertTrue(ChatMessage.objects.filter(pk=fwd_msg_id).exists())
        mock_s3.delete_object.assert_not_called()

        # Now delete & purge the forwarded copy too -> R2 file SHOULD finally be deleted!
        alice_client.delete(f'/api/chat/messages/{fwd_msg_id}/')
        ChatMessage.objects.filter(pk=fwd_msg_id).update(
            purge_after=timezone.now() - timedelta(minutes=5)
        )
        with patch('api.storage_r2.get_client', return_value=mock_s3):
            res_purge2 = purge_expired_deleted_chat_messages()

        self.assertEqual(res_purge2['purged_count'], 1)
        self.assertEqual(res_purge2['media_deleted_count'], 1)
        mock_s3.delete_object.assert_called_once_with(Bucket='test-bucket', Key=shared_key)

    def test_mentions_and_mute_breaking_in_pulse(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        charlie_client = self._client_for(self.charlie)

        grp_id = self._create_group(alice_client, 'جروب التشطيب', [self.bob, self.charlie])

        # Bob mutes the group
        mute_res = bob_client.post(f'/api/chat/conversations/{grp_id}/toggle-mute/', format='json')
        self.assertEqual(mute_res.status_code, status.HTTP_200_OK)
        self.assertTrue(mute_res.data['is_muted'])

        # 1. Alice sends normal message (no mention) -> muted for Bob, unmuted for Charlie
        normal_msg = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'text', 'content': 'متابعة عادية بدون منشن'},
            format='json',
        )
        self.assertEqual(normal_msg.status_code, status.HTTP_201_CREATED)

        bob_pulse1 = bob_client.get('/api/chat/pulse/').data
        self.assertEqual(bob_pulse1['total_unread_count'], 1)
        self.assertEqual(bob_pulse1['muted_unread_count'], 1)
        self.assertEqual(bob_pulse1['unmuted_unread_count'], 0)
        self.assertEqual(bob_pulse1['unread_mentions_count'], 0)
        self.assertIn(grp_id, bob_pulse1['muted_conversation_ids'])
        self.assertFalse(bob_pulse1['latest_message']['should_play_sound'])
        self.assertIsNone(bob_pulse1['latest_alertable_message_id'])

        charlie_pulse1 = charlie_client.get('/api/chat/pulse/').data
        self.assertEqual(charlie_pulse1['unmuted_unread_count'], 1)
        self.assertTrue(charlie_pulse1['latest_message']['should_play_sound'])
        self.assertEqual(charlie_pulse1['latest_alertable_message_id'], normal_msg.data['id'])

        # 2. Alice mentions Bob directly -> BREAKS MUTE for Bob!
        mention_msg = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'text',
                'content': f'@{self.bob.real_name} راجع الشحنة فوراً',
                'mentioned_user_keys': [chat_user_key(self.bob)],
            },
            format='json',
        )
        self.assertEqual(mention_msg.status_code, status.HTTP_201_CREATED)
        self.assertIn(chat_user_key(self.bob), mention_msg.data['mentioned_user_keys'])

        bob_pulse2 = bob_client.get('/api/chat/pulse/').data
        self.assertEqual(bob_pulse2['unread_mentions_count'], 1)
        self.assertEqual(bob_pulse2['per_conversation_mentions'][str(grp_id)], 1)
        self.assertTrue(bob_pulse2['latest_message']['mentions_me'])
        self.assertTrue(bob_pulse2['latest_message']['should_play_sound'])
        self.assertEqual(bob_pulse2['latest_alertable_message_id'], mention_msg.data['id'])

        # 3. Alice uses @الكل -> mentions everyone including muted Bob
        all_msg = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'text', 'content': '@الكل اجتماع بعد 10 دقائق'},
            format='json',
        )
        self.assertEqual(all_msg.status_code, status.HTTP_201_CREATED)
        self.assertTrue(all_msg.data['mentions_all'])

        bob_pulse3 = bob_client.get('/api/chat/pulse/').data
        self.assertEqual(bob_pulse3['unread_mentions_count'], 2)
        self.assertTrue(bob_pulse3['latest_message']['mentions_me'])
        self.assertTrue(bob_pulse3['latest_message']['should_play_sound'])

        # Toggle mute back off
        unmute_res = bob_client.post(f'/api/chat/conversations/{grp_id}/toggle-mute/', format='json')
        self.assertFalse(unmute_res.data['is_muted'])

    @override_settings(**R2_TEST_SETTINGS)
    def test_pin_reactions_acknowledge_saved_search_and_media_drawer(self):
        alice_client = self._client_for(self.alice)
        bob_client = self._client_for(self.bob)
        charlie_client = self._client_for(self.charlie)

        grp_id = self._create_group(alice_client, 'جروب التشغيل الرئيسي', [self.bob, self.charlie])

        # 1. Message with require_ack=True
        ack_msg_res = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'text',
                'content': 'تعليمات إلزامية: تسليم دفعة 500 قطعة قبل 4 عصراً',
                'require_ack': True,
            },
            format='json',
        )
        self.assertEqual(ack_msg_res.status_code, status.HTTP_201_CREATED)
        ack_msg_id = ack_msg_res.data['id']
        self.assertTrue(ack_msg_res.data['require_ack'])
        self.assertEqual(ack_msg_res.data['ack_count'], 0)
        self.assertEqual(ack_msg_res.data['total_recipients'], 2)
        self.assertEqual(len(ack_msg_res.data['pending_names']), 2)

        # Sender cannot ack own message -> 400
        self.assertEqual(
            alice_client.post(f'/api/chat/messages/{ack_msg_id}/acknowledge/', format='json').status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Bob acknowledges
        bob_ack = bob_client.post(f'/api/chat/messages/{ack_msg_id}/acknowledge/', format='json')
        self.assertEqual(bob_ack.status_code, status.HTTP_200_OK)
        self.assertEqual(bob_ack.data['ack_count'], 1)
        self.assertEqual(bob_ack.data['total_recipients'], 2)
        self.assertIn(self.bob.real_name, bob_ack.data['acked_names'])
        self.assertIn(self.charlie.real_name, bob_ack.data['pending_names'])

        # Charlie acknowledges -> 2 / 2
        charlie_ack = charlie_client.post(f'/api/chat/messages/{ack_msg_id}/acknowledge/', format='json')
        self.assertEqual(charlie_ack.status_code, status.HTTP_200_OK)
        self.assertEqual(charlie_ack.data['ack_count'], 2)
        self.assertEqual(charlie_ack.data['pending_names'], [])

        # 2. Pin message
        pin_res = alice_client.post(f'/api/chat/messages/{ack_msg_id}/toggle-pin/', format='json')
        self.assertEqual(pin_res.status_code, status.HTTP_200_OK)
        self.assertTrue(pin_res.data['is_pinned'])
        self.assertEqual(pin_res.data['pinned_by_name'], self.alice.real_name)

        msgs_res = bob_client.get(f'/api/chat/conversations/{grp_id}/messages/')
        self.assertEqual(len(msgs_res.data['pinned_messages']), 1)
        self.assertEqual(msgs_res.data['pinned_messages'][0]['id'], ack_msg_id)

        # Unpin
        unpin_res = alice_client.post(f'/api/chat/messages/{ack_msg_id}/toggle-pin/', format='json')
        self.assertFalse(unpin_res.data['is_pinned'])

        # 3. Reactions (👍, ✅, 👀) + reject invalid emoji
        r1 = bob_client.post(f'/api/chat/messages/{ack_msg_id}/react/', {'emoji': '👍'}, format='json')
        self.assertEqual(r1.status_code, status.HTTP_200_OK)
        self.assertEqual(r1.data['action'], 'added')
        r2 = charlie_client.post(f'/api/chat/messages/{ack_msg_id}/react/', {'emoji': '👍'}, format='json')
        self.assertEqual(r2.data['reactions'][0]['count'], 2)
        self.assertIn(self.bob.real_name, r2.data['reactions'][0]['user_names'])
        self.assertIn(self.charlie.real_name, r2.data['reactions'][0]['user_names'])

        # Toggle off Bob's 👍
        r3 = bob_client.post(f'/api/chat/messages/{ack_msg_id}/react/', {'emoji': '👍'}, format='json')
        self.assertEqual(r3.data['action'], 'removed')
        self.assertEqual(r3.data['reactions'][0]['count'], 1)

        # Invalid emoji -> 400
        bad_r = bob_client.post(f'/api/chat/messages/{ack_msg_id}/react/', {'emoji': '🔥'}, format='json')
        self.assertEqual(bad_r.status_code, status.HTTP_400_BAD_REQUEST)

        # 4. Saved messages (⭐)
        save_res = bob_client.post(f'/api/chat/messages/{ack_msg_id}/toggle-save/', format='json')
        self.assertEqual(save_res.status_code, status.HTTP_200_OK)
        self.assertTrue(save_res.data['is_saved'])

        saved_list = bob_client.get('/api/chat/saved/')
        self.assertEqual(saved_list.status_code, status.HTTP_200_OK)
        self.assertEqual(saved_list.data['count'], 1)
        self.assertEqual(saved_list.data['saved_messages'][0]['message']['id'], ack_msg_id)
        self.assertEqual(saved_list.data['saved_messages'][0]['conversation_title'], 'جروب التشغيل الرئيسي')

        # Unsave
        unsave_res = bob_client.post(f'/api/chat/messages/{ack_msg_id}/toggle-save/', format='json')
        self.assertFalse(unsave_res.data['is_saved'])
        self.assertEqual(bob_client.get('/api/chat/saved/').data['count'], 0)

        # 5. Media Drawer (images, voices, model_cards) & Search
        alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'image',
                'content': 'صورة الفحص',
                'media_url': 'https://cdn.example.com/img1.jpg',
                'media_storage_key': 'chat_images/img1.jpg',
            },
            format='json',
        )
        alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'voice',
                'media_url': 'https://cdn.example.com/voice1.webm',
                'media_storage_key': 'chat_voice/voice1.webm',
                'audio_duration_seconds': 30,
            },
            format='json',
        )
        alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'model_card',
                'attached_model_id': get_ext_id(self.model_item),
            },
            format='json',
        )
        # Soft-deleted secret message must NEVER appear in search or media drawer
        secret_msg = alice_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'image',
                'content': 'كلمة_سرية_محذوفة',
                'media_url': 'https://cdn.example.com/deleted.jpg',
                'media_storage_key': 'chat_images/deleted.jpg',
            },
            format='json',
        ).data['id']
        alice_client.delete(f'/api/chat/messages/{secret_msg}/')

        media_res = bob_client.get(f'/api/chat/conversations/{grp_id}/media/')
        self.assertEqual(media_res.status_code, status.HTTP_200_OK)
        self.assertEqual(media_res.data['counts']['images'], 1)
        self.assertEqual(media_res.data['counts']['voices'], 1)
        self.assertEqual(media_res.data['counts']['model_cards'], 1)

        # Search by text & by model code; secret deleted text returns 0
        s1 = bob_client.get(f'/api/chat/conversations/{grp_id}/messages/?search=500')
        self.assertEqual(len(s1.data['messages']), 1)
        self.assertEqual(s1.data['messages'][0]['id'], ack_msg_id)

        s2 = bob_client.get(f'/api/chat/conversations/{grp_id}/messages/?search=MOD-2026-99')
        self.assertEqual(len(s2.data['messages']), 1)
        self.assertEqual(s2.data['messages'][0]['message_type'], 'model_card')

        s_secret = bob_client.get(f'/api/chat/conversations/{grp_id}/messages/?search=كلمة_سرية_محذوفة')
        self.assertEqual(len(s_secret.data['messages']), 0)

    def test_sudo_full_phase2_compatibility(self):
        sudo_client = self._client_for(self.sudo_user)
        alice_client = self._client_for(self.alice)

        grp_id = self._create_group(sudo_client, 'جروب الإدارة العليا', [self.alice, self.bob])

        # Sudo sends model_card with require_ack + mention
        mc = sudo_client.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {
                'message_type': 'model_card',
                'attached_model_id': get_ext_id(self.model_item),
                'content': '@الكل اعتماد نهائي للموديل',
                'require_ack': True,
            },
            format='json',
        )
        self.assertEqual(mc.status_code, status.HTTP_201_CREATED)
        msg_id = mc.data['id']
        self.assertTrue(mc.data['mentions_all'])
        self.assertTrue(mc.data['require_ack'])

        # Sudo pins, reacts, saves, mutes, searches, reads media drawer, and forwards
        self.assertEqual(sudo_client.post(f'/api/chat/messages/{msg_id}/toggle-pin/', format='json').status_code, 200)
        self.assertEqual(sudo_client.post(f'/api/chat/messages/{msg_id}/react/', {'emoji': '✅'}, format='json').status_code, 200)
        self.assertEqual(sudo_client.post(f'/api/chat/messages/{msg_id}/toggle-save/', format='json').status_code, 200)
        self.assertEqual(sudo_client.get('/api/chat/saved/').data['count'], 1)
        self.assertEqual(sudo_client.post(f'/api/chat/conversations/{grp_id}/toggle-mute/', format='json').status_code, 200)
        self.assertEqual(sudo_client.get(f'/api/chat/conversations/{grp_id}/media/').data['counts']['model_cards'], 1)
        self.assertEqual(len(sudo_client.get(f'/api/chat/conversations/{grp_id}/messages/?search=اعتماد').data['messages']), 1)

        # Alice acknowledges Sudo's instruction
        ack_res = alice_client.post(f'/api/chat/messages/{msg_id}/acknowledge/', format='json')
        self.assertEqual(ack_res.status_code, status.HTTP_200_OK)
        self.assertEqual(ack_res.data['ack_count'], 1)
        self.assertEqual(ack_res.data['total_recipients'], 2)

        # Sudo forwards to a direct conversation with Charlie
        direct_c = sudo_client.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.charlie)},
            format='json',
        ).data['id']
        fwd = sudo_client.post(
            f'/api/chat/messages/{msg_id}/forward/',
            {'target_conversation_ids': [direct_c]},
            format='json',
        )
        self.assertEqual(fwd.status_code, status.HTTP_201_CREATED)
        self.assertEqual(fwd.data['forwarded_messages'][0]['attached_model_snapshot']['model_code'], 'MOD-2026-99')
