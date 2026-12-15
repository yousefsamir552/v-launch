from datetime import date, timedelta
from decimal import Decimal
from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AppNotification,
    AuditLog,
    ModelAccessory,
    ModelItem,
    Role,
    SewingDispatch,
    UserProfile,
)
from .models_production import ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep


class AccessoriesReadinessGateTests(TestCase):
    def setUp(self):
        self.role_sewing_only = Role.objects.create(
            name='مسؤول مكن فقط',
            permissions_json={
                'sewing_view': True,
                'sewing_edit': True,
                'models_tracking_view': True,
            },
        )
        self.role_acc_confirmer = Role.objects.create(
            name='مؤكد جاهزية الإكسسوارات',
            permissions_json={
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
                'confirm_accessories_ready': True,
                'models_tracking_view': True,
            },
        )
        self.role_manager = Role.objects.create(
            name='مدير صلاحيات',
            permissions_json={
                'manage_permissions': True,
                'sewing_view': True,
                'sewing_edit': True,
                'models_tracking_view': True,
            },
        )

        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='حساب السيادة',
            is_sudo=True,
            is_active=True,
            auth_token='tok-sudo-acc-gate',
        )
        self.sewing_user = UserProfile.objects.create(
            username='sewing_op',
            real_name='مشرف المكن',
            role=self.role_sewing_only,
            is_active=True,
            auth_token='tok-sew-acc-gate',
        )
        self.confirmer_user = UserProfile.objects.create(
            username='acc_confirmer',
            real_name='أمين الإكسسوارات',
            role=self.role_acc_confirmer,
            is_active=True,
            auth_token='tok-conf-acc-gate',
        )
        self.manager_user = UserProfile.objects.create(
            username='admin_mgr',
            real_name='المدير العام',
            role=self.role_manager,
            is_active=True,
            auth_token='tok-mgr-acc-gate',
        )

        self.legacy_model = ModelItem.objects.create(
            model_code='331',
            model_type='أولادي',
            status='جاهز للمكن',
            target_cut_quantity=100,
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            cut_pants_pieces=100,
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'sewing', 'pants': 'sewing'},
            routing_mode='legacy',
        )
        ModelAccessory.objects.create(
            model=self.legacy_model,
            accessory_name='زرار كبسولة',
            accessory_code='BTN-01',
            target_type='shirt',
            piece_consumption=Decimal('2'),
            planned_quantity=Decimal('200'),
            is_issued=True,
            issued_quantity=Decimal('200'),
        )
        ModelAccessory.objects.create(
            model=self.legacy_model,
            accessory_name='تيكت مقاس',
            accessory_code='LBL-02',
            target_type='shirt',
            piece_consumption=Decimal('1'),
            planned_quantity=Decimal('100'),
            is_issued=False,
            issued_quantity=Decimal('0'),
        )

        # Dynamic Visual Routing model positioned at sewing stage
        self.custom_model = ModelItem.objects.create(
            model_code='DR-405',
            model_type='بناتي',
            status='جاهز للمكن',
            target_cut_quantity=80,
            total_cut_pieces=80,
            routing_mode='custom',
        )
        self.custom_group = ModelRoutingGroup.objects.create(
            model_item=self.custom_model,
            name='تيشرت كامل',
            garment_type='shirt',
            sort_order=1,
        )
        self.custom_piece = ModelRoutingPiece.objects.create(
            model_item=self.custom_model,
            group=self.custom_group,
            name='صدر',
            sort_order=1,
            current_step_index=2,
        )
        ModelRoutingStep.objects.create(
            piece=self.custom_piece,
            step_index=1,
            stage_key='cutting',
            cycle_number=1,
            label='القص',
        )
        ModelRoutingStep.objects.create(
            piece=self.custom_piece,
            step_index=2,
            stage_key='sewing',
            cycle_number=1,
            label='المكن',
        )

        self.expected_date = (date.today() + timedelta(days=5)).isoformat()

    def _client_for(self, token=None):
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    def test_toggle_accessories_ready_rbac_and_audit(self):
        url = f'/api/models/{self.legacy_model.pk}/toggle-accessories-ready/'

        # Unauthenticated -> 403
        res_anon = self._client_for().post(url, {'ready': True}, format='json')
        self.assertEqual(res_anon.status_code, 403)

        # Unauthorized regular user (no confirm_accessories_ready) -> 403
        res_denied = self._client_for(self.sewing_user.auth_token).post(
            url, {'ready': True}, format='json'
        )
        self.assertEqual(res_denied.status_code, 403)

        # Authorized user (confirm_accessories_ready) -> 200
        AuditLog.objects.all().delete()
        res_ok = self._client_for(self.confirmer_user.auth_token).post(
            url, {'ready': True}, format='json'
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertTrue(res_ok.data['accessories_ready_for_sewing'])
        self.assertEqual(res_ok.data['accessories_ready_confirmed_by'], 'أمين الإكسسوارات')
        self.assertIsNotNone(res_ok.data['accessories_ready_confirmed_at'])

        self.legacy_model.refresh_from_db()
        self.assertTrue(self.legacy_model.accessories_ready_for_sewing)
        self.assertEqual(self.legacy_model.accessories_ready_confirmed_by, 'أمين الإكسسوارات')
        self.assertIsNotNone(self.legacy_model.accessories_ready_confirmed_at)
        self.assertTrue(
            AuditLog.objects.filter(target_name='331', details__contains='تأكيد جاهزية إكسسوارات').exists()
        )

        # Sudo can revoke (ready=False) and AuditLog records it via include_sudo=True
        AuditLog.objects.all().delete()
        res_sudo_off = self._client_for(self.sudo_user.auth_token).post(
            url, {'ready': False}, format='json'
        )
        self.assertEqual(res_sudo_off.status_code, 200)
        self.assertFalse(res_sudo_off.data['accessories_ready_for_sewing'])
        self.assertEqual(res_sudo_off.data['accessories_ready_confirmed_by'], '')
        self.assertIsNone(res_sudo_off.data['accessories_ready_confirmed_at'])
        self.assertTrue(
            AuditLog.objects.filter(target_name='331', details__contains='إلغاء تأكيد').exists()
        )

        # Sudo can confirm (toggle without body)
        res_sudo_on = self._client_for(self.sudo_user.auth_token).post(url, {}, format='json')
        self.assertEqual(res_sudo_on.status_code, 200)
        self.assertTrue(res_sudo_on.data['accessories_ready_for_sewing'])

        # Manager with manage_permissions can also toggle
        res_mgr = self._client_for(self.manager_user.auth_token).post(
            url, {'ready': False}, format='json'
        )
        self.assertEqual(res_mgr.status_code, 200)
        self.assertFalse(res_mgr.data['accessories_ready_for_sewing'])

    def test_legacy_sewing_entry_blocked_with_409_when_unconfirmed(self):
        client = self._client_for(self.sewing_user.auth_token)
        res = client.post(
            f'/api/models/{self.legacy_model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة أبو أحمد',
                'pieces_count': 100,
                'expected_delivery_date': self.expected_date,
                'piece_type': 'shirt',
            },
            format='json',
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data['code'], 'accessories_not_ready')
        self.assertEqual(res.data['model_id'], self.legacy_model.pk)
        self.assertEqual(res.data['model_code'], '331')
        self.assertEqual(len(res.data['accessories_summary']), 2)
        self.assertEqual(res.data['accessories_summary'][0]['name'], 'زرار كبسولة')
        self.assertTrue(res.data['accessories_summary'][0]['is_issued'])
        self.assertEqual(res.data['accessories_summary'][1]['name'], 'تيكت مقاس')
        self.assertFalse(res.data['accessories_summary'][1]['is_issued'])
        self.assertEqual(SewingDispatch.objects.filter(model=self.legacy_model).count(), 0)

    def test_dynamic_routing_sewing_entry_blocked_with_409_when_unconfirmed(self):
        client = self._client_for(self.sewing_user.auth_token)
        res = client.post(
            f'/api/models/{self.custom_model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة النور',
                'pieces_count': 80,
                'expected_delivery_date': self.expected_date,
                'routing_group_id': self.custom_group.pk,
            },
            format='json',
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data['code'], 'accessories_not_ready')
        self.assertEqual(res.data['model_code'], 'DR-405')
        self.assertEqual(SewingDispatch.objects.filter(model=self.custom_model).count(), 0)

    def test_sewing_entry_rejects_wrong_confirm_model_code(self):
        client = self._client_for(self.sewing_user.auth_token)
        res_wrong = client.post(
            f'/api/models/{self.legacy_model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة أبو أحمد',
                'pieces_count': 100,
                'expected_delivery_date': self.expected_date,
                'piece_type': 'shirt',
                'override_accessories_gate': True,
                'confirm_model_code': '999',
            },
            format='json',
        )
        self.assertEqual(res_wrong.status_code, 409)
        self.assertEqual(res_wrong.data['code'], 'accessories_not_ready')
        self.assertEqual(SewingDispatch.objects.filter(model=self.legacy_model).count(), 0)

    def test_sewing_entry_override_succeeds_with_arabic_digits_and_notifies_then_clears_on_confirm(self):
        client = self._client_for(self.sewing_user.auth_token)
        AuditLog.objects.all().delete()
        AppNotification.objects.all().delete()

        # Pass Arabic-Indic digits '٣٣١' for model code '331'
        res_override = client.post(
            f'/api/models/{self.legacy_model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة أبو أحمد',
                'pieces_count': 100,
                'expected_delivery_date': self.expected_date,
                'piece_type': 'shirt',
                'override_accessories_gate': True,
                'confirm_model_code': '٣٣١',
                'override_reason': 'الإكسسوارات في الطريق',
            },
            format='json',
        )
        self.assertEqual(res_override.status_code, 200)
        self.assertEqual(SewingDispatch.objects.filter(model=self.legacy_model).count(), 1)

        self.legacy_model.refresh_from_db()
        self.assertFalse(self.legacy_model.accessories_ready_for_sewing)
        self.assertTrue(self.legacy_model.entered_sewing_without_accessories_confirmation)
        self.assertEqual(self.legacy_model.sewing_accessories_override_by, 'مشرف المكن')
        self.assertIsNotNone(self.legacy_model.sewing_accessories_override_at)
        self.assertEqual(self.legacy_model.sewing_accessories_override_reason, 'الإكسسوارات في الطريق')

        # AuditLog written
        self.assertTrue(
            AuditLog.objects.filter(
                target_name='331',
                details__contains='تجاوز بوابة جاهزية الإكسسوارات',
            ).exists()
        )

        # Notifications sent to Sudo, manage_permissions, confirm_accessories_ready — NOT sewing_user
        notified_ids = set(
            AppNotification.objects.filter(
                stage='accessories_readiness',
                model=self.legacy_model,
            ).values_list('user_id', flat=True)
        )
        self.assertIn(self.sudo_user.pk, notified_ids)
        self.assertIn(self.confirmer_user.pk, notified_ids)
        self.assertIn(self.manager_user.pk, notified_ids)
        self.assertNotIn(self.sewing_user.pk, notified_ids)

        # Dynamic Routing override also succeeds (case-insensitive + Arabic digits)
        res_dr_override = self._client_for(self.sudo_user.auth_token).post(
            f'/api/models/{self.custom_model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة النور',
                'pieces_count': 80,
                'expected_delivery_date': self.expected_date,
                'routing_group_id': self.custom_group.pk,
                'override_accessories_gate': True,
                'confirm_model_code': 'dr-٤٠٥',
                'override_reason': 'تجاوز طارئ',
            },
            format='json',
        )
        self.assertEqual(res_dr_override.status_code, 200)
        self.custom_model.refresh_from_db()
        self.assertTrue(self.custom_model.entered_sewing_without_accessories_confirmation)

        # Confirming ready=True later clears entered_sewing_without_accessories_confirmation
        res_confirm = self._client_for(self.confirmer_user.auth_token).post(
            f'/api/models/{self.legacy_model.pk}/toggle-accessories-ready/',
            {'ready': True},
            format='json',
        )
        self.assertEqual(res_confirm.status_code, 200)
        self.assertTrue(res_confirm.data['accessories_ready_for_sewing'])
        self.assertFalse(res_confirm.data['entered_sewing_without_accessories_confirmation'])
        self.legacy_model.refresh_from_db()
        self.assertTrue(self.legacy_model.accessories_ready_for_sewing)
        self.assertFalse(self.legacy_model.entered_sewing_without_accessories_confirmation)
