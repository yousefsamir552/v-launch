"""
Comprehensive backend tests for Prompt 2 of 4:
1. Granular 14-Channel Role & User Notification Matrix (decoupled from 87/87 security permissions)
2. Backfill & API persistence for Role.notification_permissions & UserProfile.custom_notification_permissions
3. Granular enforcement on GET /api/notifications/ & Web Push delivery (including Sudo bypass)
4. General Consumable Accessories (is_general_consumable) anomaly suppression on withdrawal (vs direct edit)
5. Rich Forensic Context on MaterialAnomalyEvent (zero N+1) + 1-click promote-consumable
6. Atomic Bulk Approve + Single Approve ETag safety (NEVER bumps 'state' cache version) + AuditLog for Admin & Sudo
"""
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
import re
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .cache_version import bump_cache_version, get_cache_version
from .models_auth import (
    ALL_NOTIFICATION_PERMISSION_KEYS,
    Role,
    UserProfile,
    can_receive_notification,
    derive_default_notifications_from_role_perms,
)
from .models_production import (
    AppNotification,
    AuditLog,
    ModelItem,
    PrintDispatch,
)
from .models_push import WebPushSubscription
from .models_warehouse import (
    Accessory,
    AccessoryTransaction,
    MaterialAnomalyEvent,
)
from .services_push import send_push_to_owners


class NotificationPermissionsAndAnomaliesTests(TestCase):
    def setUp(self):
        self.today = date.today()
        self.yesterday = self.today - timedelta(days=1)

        # Sudo account
        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='مدير الطوارئ',
            is_sudo=True,
            is_active=True,
            rank_level=0,
            auth_token='tok-p2-sudo',
        )

        # Admin role with manage_permissions & material_anomaly_resolve
        self.admin_role = Role.objects.create(
            name='مدير رقابة الاختبار',
            rank_level=1,
            permissions_json={
                'manage_permissions': True,
                'manage_users': True,
                'printing_view': True,
                'printing_edit': True,
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
                'material_anomaly_alerts': True,
                'material_anomaly_resolve': True,
            },
            notification_permissions={k: True for k in ALL_NOTIFICATION_PERMISSION_KEYS},
        )
        self.admin_user = UserProfile.objects.create(
            username='p2_admin',
            real_name='أحمد المدير',
            role=self.admin_role,
            role_title=self.admin_role.name,
            is_active=True,
            rank_level=1,
            auth_token='tok-p2-admin',
        )

        # Printing operator WITH printing_view + printing_edit, WITHOUT notif_delay_printing
        self.print_role = Role.objects.create(
            name='مشغل مطابع بدون تنبيهات تأخير',
            rank_level=3,
            permissions_json={
                'printing_view': True,
                'printing_edit': True,
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
            },
            notification_permissions={
                **{k: False for k in ALL_NOTIFICATION_PERMISSION_KEYS},
                'notif_stock_accessories': True,
            },
        )
        self.print_operator = UserProfile.objects.create(
            username='p2_print_op',
            real_name='محمود مشغل المطابع',
            role=self.print_role,
            role_title=self.print_role.name,
            is_active=True,
            rank_level=3,
            auth_token='tok-p2-print-op',
        )

        # Model + overdue print dispatch
        self.model_item = ModelItem.objects.create(
            model_code='M-P2-435',
            model_type='بناتي',
            status='في المطابع',
        )
        self.print_dispatch = PrintDispatch.objects.create(
            model=self.model_item,
            print_house='مطبعة النيل',
            pieces_count=120,
            status='في المطبعة',
            expected_delivery_date=self.yesterday,
        )

    def _client(self, profile: UserProfile) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return client

    # ------------------------------------------------------------------
    # 1. Strict 87 / 87 Security Matrix Preservation + 14 / 14 Notif Symmetry
    # ------------------------------------------------------------------
    def test_87_security_matrix_preserved_and_14_notification_keys_symmetric(self):
        role_perms = Role().get_permissions_dict()
        self.assertEqual(len(role_perms), 87)
        for notif_key in ALL_NOTIFICATION_PERMISSION_KEYS:
            self.assertNotIn(notif_key, role_perms)

        self.assertEqual(len(ALL_NOTIFICATION_PERMISSION_KEYS), 14)

        fe_catalog = (
            Path(__file__).resolve().parents[2]
            / 'src'
            / 'utils'
            / 'notificationPermissionsCatalog.ts'
        ).read_text(encoding='utf-8')
        fe_keys = set(re.findall(r"key:\s*'(notif_[a-z0-9_]+)'", fe_catalog))
        self.assertEqual(len(fe_keys), 14)
        self.assertEqual(fe_keys, set(ALL_NOTIFICATION_PERMISSION_KEYS))

    # ------------------------------------------------------------------
    # 2. Decoupled Printing Access vs Printing Delay Notification + Employee Overrides + Sudo
    # ------------------------------------------------------------------
    def test_printing_access_decoupled_from_printing_delay_notifications(self):
        c_op = self._client(self.print_operator)
        c_sudo = self._client(self.sudo_user)

        # Operator CAN access printing dispatches endpoint (has printing_view & printing_edit)
        res_dispatches = c_op.get('/api/dispatches/')
        self.assertEqual(res_dispatches.status_code, status.HTTP_200_OK)

        # Operator does NOT receive printing delay notification because notif_delay_printing=False on Role
        res_notifs_op = c_op.get('/api/notifications/')
        self.assertEqual(res_notifs_op.status_code, status.HTTP_200_OK)
        op_ids = [n['id'] for n in res_notifs_op.data.get('notifications', [])]
        self.assertFalse(any(nid.startswith('notif-print-') for nid in op_ids))

        # Sudo ALWAYS receives the printing delay notification
        res_notifs_sudo = c_sudo.get('/api/notifications/')
        self.assertEqual(res_notifs_sudo.status_code, status.HTTP_200_OK)
        sudo_ids = [n['id'] for n in res_notifs_sudo.data.get('notifications', [])]
        self.assertTrue(any(nid.startswith('notif-print-') for nid in sudo_ids))

        # Enabling custom_notification_permissions override on employee turns printing delay alert ON
        self.print_operator.custom_notification_permissions = {'notif_delay_printing': True}
        self.print_operator.save(update_fields=['custom_notification_permissions'])
        bump_cache_version('notifications')

        res_notifs_op_after = c_op.get('/api/notifications/')
        self.assertEqual(res_notifs_op_after.status_code, status.HTTP_200_OK)
        op_ids_after = [n['id'] for n in res_notifs_op_after.data.get('notifications', [])]
        self.assertTrue(any(nid.startswith('notif-print-') for nid in op_ids_after))

        # Disabling custom override back to False hides it again even if Role has it True
        self.print_role.notification_permissions = {
            **self.print_role.notification_permissions,
            'notif_delay_printing': True,
        }
        self.print_role.save(update_fields=['notification_permissions'])
        self.print_operator.custom_notification_permissions = {'notif_delay_printing': False}
        self.print_operator.save(update_fields=['custom_notification_permissions'])
        bump_cache_version('notifications')

        res_notifs_op_muted = c_op.get('/api/notifications/')
        self.assertEqual(res_notifs_op_muted.status_code, status.HTTP_200_OK)
        self.assertFalse(
            any(nid.startswith('notif-print-') for nid in [n['id'] for n in res_notifs_op_muted.data.get('notifications', [])])
        )

    # ------------------------------------------------------------------
    # 3. Legacy Role Backfill & Role/User API Persistence
    # ------------------------------------------------------------------
    def test_role_notification_backfill_and_api_create_update(self):
        legacy_role = Role.objects.create(
            name='دور قديم بدون إشعارات',
            rank_level=3,
            permissions_json={
                'printing_view': True,
                'fabric_warehouse_edit': True,
                'manage_permissions': False,
            },
            notification_permissions={},
        )
        derived = legacy_role.get_notification_permissions_dict()
        self.assertTrue(derived['notif_delay_printing'])
        self.assertTrue(derived['notif_stock_fabric'])
        self.assertFalse(derived['notif_delay_sewing'])
        self.assertFalse(derived['notif_material_anomalies'])

        # Creating a brand-new role via API saves exact notification_permissions (omitted -> False)
        c_sudo = self._client(self.sudo_user)
        create_res = c_sudo.post(
            '/api/roles/',
            {
                'name': 'منسق متابعة فقط',
                'description': 'يستقبل تنبيهات التأخير بدون صلاحية تعديل',
                'rank_level': 3,
                'permissions': {'printing_view': True},
                'notification_permissions': {
                    'notif_delay_printing': True,
                    'notif_delay_sewing': True,
                },
            },
            format='json',
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        saved_notifs = create_res.data['notification_permissions']
        self.assertEqual(len(saved_notifs), 14)
        self.assertTrue(saved_notifs['notif_delay_printing'])
        self.assertTrue(saved_notifs['notif_delay_sewing'])
        self.assertFalse(saved_notifs['notif_material_anomalies'])
        self.assertFalse(saved_notifs['notif_stock_fabric'])

        # Updating employee custom_notification_permissions via API
        upd_user = c_sudo.patch(
            f'/api/users/{self.print_operator.client_id}/',
            {
                'custom_notification_permissions': {'notif_delay_printing': True},
            },
            format='json',
        )
        self.assertEqual(upd_user.status_code, status.HTTP_200_OK)
        self.assertEqual(
            upd_user.data['custom_notification_permissions'],
            {'notif_delay_printing': True},
        )
        self.assertTrue(upd_user.data['effective_notification_permissions']['notif_delay_printing'])

        # Resetting back to role inheritance (None)
        reset_user = c_sudo.patch(
            f'/api/users/{self.print_operator.client_id}/',
            {'custom_notification_permissions': None},
            format='json',
        )
        self.assertEqual(reset_user.status_code, status.HTTP_200_OK)
        self.assertIsNone(reset_user.data['custom_notification_permissions'])
        self.assertFalse(reset_user.data['effective_notification_permissions']['notif_delay_printing'])

    # ------------------------------------------------------------------
    # 4. Web Push Filtering by Notification Channel
    # ------------------------------------------------------------------
    def test_web_push_respects_granular_notification_channel(self):
        WebPushSubscription.objects.create(
            owner_key=self.print_operator.client_id,
            endpoint='https://push.example.test/op-sub',
            p256dh='k1',
            auth='a1',
            is_active=True,
        )
        WebPushSubscription.objects.create(
            owner_key='user-sudo',
            endpoint='https://push.example.test/sudo-sub',
            p256dh='k2',
            auth='a2',
            is_active=True,
        )

        pushed_endpoints = []

        def fake_webpush(subscription_info, **kwargs):
            pushed_endpoints.append(subscription_info['endpoint'])

        with patch('api.services_push.webpush', side_effect=fake_webpush):
            res = send_push_to_owners(
                [self.print_operator.client_id, 'user-sudo'],
                title='تنبيه رقابة خامات',
                body='اختبار قناة الإشعار',
                notification_channel='notif_material_anomalies',
                async_dispatch=False,
            )
        self.assertEqual(res['sent'], 1)
        self.assertEqual(pushed_endpoints, ['https://push.example.test/sudo-sub'])

    # ------------------------------------------------------------------
    # 5. General Consumable Accessories & Rich Forensic Anomaly Details
    # ------------------------------------------------------------------
    def test_general_consumable_suppresses_withdrawal_anomaly_while_regular_creates_forensic_anomaly(self):
        c_op = self._client(self.print_operator)
        c_admin = self._client(self.admin_user)

        # 5A. Create a General Consumable accessory (e.g. cleaning thread)
        consumable_res = c_op.post(
            '/api/accessories/',
            {
                'code': 'CONS-001',
                'name': 'بكر تنظيف عام',
                'unit': 'بكرة',
                'quantity': 50,
                'min_threshold': 5,
                'usage_type': 'stock',
                'is_general_consumable': True,
            },
            format='json',
        )
        self.assertEqual(consumable_res.status_code, status.HTTP_201_CREATED)
        self.assertTrue(consumable_res.data['is_general_consumable'])
        cons_id = consumable_res.data['id']

        # Withdraw WITHOUT a linked model -> creates transaction, creates ZERO anomalies!
        withdraw_cons = c_op.post(
            '/api/accessories/record_transaction/',
            {
                'accessory_id': cons_id,
                'operation': 'deduct',
                'amount': 5,
                'notes': 'صرف للماكينات اليومي',
            },
            format='json',
        )
        self.assertEqual(withdraw_cons.status_code, status.HTTP_200_OK)
        self.assertEqual(
            AccessoryTransaction.objects.filter(accessory__code='CONS-001', operation='deduct').count(),
            1,
        )
        self.assertEqual(MaterialAnomalyEvent.objects.filter(material_type='accessory').count(), 0)

        # Direct pencil edit on consumable balance MUST STILL trigger a manual_stock_adjustment anomaly!
        direct_edit = c_op.patch(
            f'/api/accessories/{cons_id}/',
            {'quantity': 40},
            format='json',
        )
        self.assertEqual(direct_edit.status_code, status.HTTP_200_OK)
        self.assertEqual(MaterialAnomalyEvent.objects.filter(material_type='accessory').count(), 1)
        direct_ev = MaterialAnomalyEvent.objects.filter(material_type='accessory').first()
        self.assertEqual(direct_ev.anomaly_type, 'manual_stock_adjustment')

        # 5B. Create a REGULAR (non-consumable) accessory and withdraw without a model -> creates anomaly with rich forensic context
        regular_res = c_op.post(
            '/api/accessories/',
            {
                'code': 'ZIP-099',
                'name': 'سوستة معدن 20 سم',
                'unit': 'قطعة',
                'quantity': 200,
                'min_threshold': 20,
                'usage_type': 'stock',
                'is_general_consumable': False,
            },
            format='json',
        )
        self.assertEqual(regular_res.status_code, status.HTTP_201_CREATED)
        self.assertFalse(regular_res.data['is_general_consumable'])
        reg_id = regular_res.data['id']

        withdraw_reg = c_op.post(
            '/api/accessories/record_transaction/',
            {
                'accessory_id': reg_id,
                'operation': 'deduct',
                'amount': 15,
                'notes': 'صرف عاجل لورشة التعديل',
            },
            format='json',
        )
        self.assertEqual(withdraw_reg.status_code, status.HTTP_200_OK)

        list_res = c_admin.get('/api/material-anomalies/?status=open')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        reg_event_data = next(
            ev for ev in list_res.data['results'] if 'ZIP-099' in ev['material_name_snapshot']
        )
        self.assertEqual(reg_event_data['source_method_code'], 'manual_withdrawal')
        self.assertIn('صرف', reg_event_data['source_method_label'])
        self.assertFalse(reg_event_data['is_linked_to_model'])
        self.assertIn('غير مرتبط بموديل', reg_event_data['linked_model_badge'])
        self.assertEqual(reg_event_data['recorded_reason'], 'صرف عاجل لورشة التعديل')
        self.assertEqual(reg_event_data['actor_role_title'], self.print_role.name)
        self.assertTrue(reg_event_data['can_promote_to_consumable'])

        # 5C. 1-Click promote-consumable flips is_general_consumable=True AND approves open unlinked withdrawal anomalies
        promote_res = c_admin.post(
            f"/api/material-anomalies/{reg_event_data['id']}/promote-consumable/",
            {},
            format='json',
        )
        self.assertEqual(promote_res.status_code, status.HTTP_200_OK)
        self.assertTrue(promote_res.data['is_general_consumable'])
        self.assertEqual(promote_res.data['approved_count'], 1)
        reg_acc = Accessory.objects.get(code='ZIP-099')
        self.assertTrue(reg_acc.is_general_consumable)

    # ------------------------------------------------------------------
    # 6. Bulk Approve & Single Approve: Atomic, AuditLog (Admin & Sudo), ZERO '/api/state/' ETag Bust!
    # ------------------------------------------------------------------
    def test_bulk_approve_and_single_approve_etag_safety_and_audit_log(self):
        c_admin = self._client(self.admin_user)
        c_sudo = self._client(self.sudo_user)
        c_op = self._client(self.print_operator)

        ev1 = MaterialAnomalyEvent.objects.create(
            anomaly_type='manual_stock_adjustment',
            severity='high',
            status='open',
            material_type='fabric',
            material_name_snapshot='قطن أبيض',
            stock_delta=Decimal('-5.000'),
            actor_name='عامل',
        )
        ev2 = MaterialAnomalyEvent.objects.create(
            anomaly_type='manual_stock_adjustment',
            severity='critical',
            status='open',
            material_type='fabric',
            material_name_snapshot='قطن أسود',
            stock_delta=Decimal('-30.000'),
            actor_name='عامل',
        )
        ev3 = MaterialAnomalyEvent.objects.create(
            anomaly_type='post_cutting_fabric_edit',
            severity='high',
            status='open',
            model_item=self.model_item,
            model_code_snapshot=self.model_item.model_code,
            material_type='fabric',
            material_name_snapshot='قطن كحلي',
            stock_delta=Decimal('-2.000'),
            actor_name='عامل',
        )

        # Ensure initial seed has already run before measuring ETag cache versions
        from .services_schema_seed import ensure_initial_seed
        ensure_initial_seed()

        # Unauthorized user cannot bulk approve
        denied = c_op.post('/api/material-anomalies/bulk-approve/', {}, format='json')
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

        # Single approve MUST NOT bump 'state' cache version (only 'notifications')
        state_ver_before_single = get_cache_version('state', ttl_seconds=0)
        notif_ver_before_single = get_cache_version('notifications', ttl_seconds=0)
        single_res = c_admin.post(
            f'/api/material-anomalies/{ev1.pk}/ignore/',
            {'resolution_note': 'تمت المراجعة الفردية'},
            format='json',
        )
        self.assertEqual(single_res.status_code, status.HTTP_200_OK)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before_single)
        self.assertGreater(int(get_cache_version('notifications', ttl_seconds=0)), int(notif_ver_before_single))

        # Bulk approve with include_critical=False approves ONLY ev3 (leaves critical ev2 open)
        state_ver_before_bulk = get_cache_version('state', ttl_seconds=0)
        notif_ver_before_bulk = get_cache_version('notifications', ttl_seconds=0)
        bulk_non_crit = c_admin.post(
            '/api/material-anomalies/bulk-approve/',
            {
                'include_critical': False,
                'resolution_note': 'اعتماد جماعي غير حرج',
            },
            format='json',
        )
        self.assertEqual(bulk_non_crit.status_code, status.HTTP_200_OK)
        self.assertEqual(bulk_non_crit.data['approved_count'], 1)
        self.assertEqual(bulk_non_crit.data['approved_ids'], [ev3.pk])
        self.assertEqual(bulk_non_crit.data['open_count'], 1)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before_bulk)
        self.assertGreater(int(get_cache_version('notifications', ttl_seconds=0)), int(notif_ver_before_bulk))

        # AuditLog recorded for regular admin
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
                user_id_ref=self.admin_user.client_id,
            ).exists()
        )

        # Sudo bulk approves remaining critical ev2 with include_sudo=True AuditLog and ZERO state cache bust
        state_ver_before_sudo = get_cache_version('state', ttl_seconds=0)
        bulk_sudo = c_sudo.post(
            '/api/material-anomalies/bulk-approve/',
            {
                'include_critical': True,
                'resolution_note': 'اعتماد جماعي من الإدارة العليا',
            },
            format='json',
        )
        self.assertEqual(bulk_sudo.status_code, status.HTTP_200_OK)
        self.assertEqual(bulk_sudo.data['approved_count'], 1)
        self.assertEqual(bulk_sudo.data['approved_ids'], [ev2.pk])
        self.assertEqual(bulk_sudo.data['open_count'], 0)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before_sudo)

        # Sudo AuditLog recorded (include_sudo=True)
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
                user_id_ref='user-sudo',
            ).exists()
        )
