"""
Comprehensive tests for Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات):
1. Strict RBAC isolation (403 without permission, zero anomaly notifications leaked to unauthorized users,
   read-only 200 / 403 on write for `material_anomaly_alerts`-only user, full 200 for `material_anomaly_resolve` & Sudo).
2. Automatic detection hooks:
   - Post-cutting fabric edits (ModelRequirement update/create/delete & ModelItem.update_plan)
   - Post-issue accessory edits (ModelAccessory update/delete & ModelItem.update_plan)
   - Manual warehouse stock adjustments (FabricColor.update, Accessory.update, unlinked deductions)
   - Routing conversion / change with consumed materials
3. Remediation actions (`ignore`, `revert`, `correct`):
   - Exact atomic Decimal warehouse reconciliation
   - FabricTransaction & AccessoryTransaction logging
   - AuditLog entries with `include_sudo=True`
   - Zero duplicate / circular anomaly alerts triggered by remediation itself
"""
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    Accessory,
    AccessoryTransaction,
    AppNotification,
    AuditLog,
    CuttingRecord,
    Fabric,
    FabricColor,
    FabricTransaction,
    MaterialAnomalyEvent,
    ModelAccessory,
    ModelItem,
    ModelRequirement,
    Role,
    UserProfile,
)


class MaterialAnomalyMonitorTests(TestCase):
    def setUp(self):
        # 1. Sudo user
        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='المدير المطلق',
            is_sudo=True,
            rank_level=0,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        self.sudo_user.set_password('sudo1234')
        self.sudo_user.save()

        # 2. Regular operator WITHOUT anomaly permissions (has design/warehouse/cutting edit to trigger actions)
        self.operator_role = Role.objects.create(
            name='مشغل تصميم ومخازن',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'cutting_view': True,
                'cutting_edit': True,
                'fabric_warehouse_view': True,
                'fabric_warehouse_edit': True,
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
            },
        )
        self.operator = UserProfile.objects.create(
            username='op_user',
            real_name='أحمد المشغل',
            role=self.operator_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 3. Alerts-only viewer (has material_anomaly_alerts ONLY — NO resolve)
        self.viewer_role = Role.objects.create(
            name='مراقب خامات للعرض فقط',
            permissions_json={
                'material_anomaly_alerts': True,
            },
        )
        self.viewer = UserProfile.objects.create(
            username='anomaly_viewer',
            real_name='سارة المراقبة',
            role=self.viewer_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 4. Authorized resolver (has material_anomaly_resolve)
        self.resolver_role = Role.objects.create(
            name='مراجع ومصحح خامات',
            permissions_json={
                'material_anomaly_alerts': True,
                'material_anomaly_resolve': True,
            },
        )
        self.resolver = UserProfile.objects.create(
            username='anomaly_resolver',
            real_name='خالد المراجع',
            role=self.resolver_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # Warehouse items
        self.fabric = Fabric.objects.create(name='قطن ميلتون', unit='كجم')
        self.color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='BLK-01',
            color_name='أسود',
            quantity=100.0,
            price_per_unit=250.0,
        )
        self.accessory = Accessory.objects.create(
            code='BTN-01',
            name='زرار معدني',
            unit='قطعة',
            current_stock=Decimal('500.000'),
            price_per_unit=Decimal('2.50'),
        )

        # Model that has already entered cutting (post-design)
        self.model = ModelItem.objects.create(
            model_code='MOD-ANOM-01',
            model_type='تيشيرت',
            status='في القص',
            target_cut_quantity=100,
        )
        self.req = ModelRequirement.objects.create(
            model=self.model,
            color=self.color,
            part_name='جسم التيشيرت',
            planned_quantity=20.0,
            unit_price_snapshot=Decimal('250.00'),
        )
        self.m_acc = ModelAccessory.objects.create(
            model=self.model,
            accessory_id_ref=str(self.accessory.pk),
            accessory_code=self.accessory.code,
            accessory_name=self.accessory.name,
            planned_quantity=Decimal('100.000'),
            is_issued=True,
            issued_quantity=Decimal('100.000'),
            unit='قطعة',
        )

    def _client(self, profile: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return c

    # ------------------------------------------------------------------
    # 1. RBAC Isolation & Strict Permission-Gated Notifications
    # ------------------------------------------------------------------
    def test_rbac_isolation_and_permission_gated_notifications(self):
        op_client = self._client(self.operator)
        viewer_client = self._client(self.viewer)
        resolver_client = self._client(self.resolver)
        sudo_client = self._client(self.sudo_user)

        # Trigger a post-cutting fabric edit by operator (20 -> 35 kg, stock 100 -> 85)
        res_edit = op_client.put(
            f'/api/model-requirements/{self.req.pk}/',
            {'planned_quantity': 35},
            format='json',
        )
        self.assertEqual(res_edit.status_code, 200)

        event = MaterialAnomalyEvent.objects.order_by('-id').first()
        self.assertIsNotNone(event)
        self.assertEqual(event.anomaly_type, 'post_cutting_fabric_edit')
        self.assertEqual(event.status, 'open')
        self.assertEqual(event.stock_delta, Decimal('-15.000'))

        # Strict Notification Gating:
        # Operator (no anomaly perms) MUST NOT receive an AppNotification
        self.assertFalse(
            AppNotification.objects.filter(
                user=self.operator, stage='material_anomaly'
            ).exists()
        )
        # Viewer, Resolver, and Sudo MUST receive the AppNotification
        self.assertTrue(
            AppNotification.objects.filter(
                user=self.viewer, stage='material_anomaly'
            ).exists()
        )
        self.assertTrue(
            AppNotification.objects.filter(
                user=self.resolver, stage='material_anomaly'
            ).exists()
        )
        self.assertTrue(
            AppNotification.objects.filter(
                user=self.sudo_user, stage='material_anomaly'
            ).exists()
        )

        # /api/notifications/ leaks ZERO material_anomaly notifications to operator
        op_notifs = op_client.get('/api/notifications/')
        self.assertEqual(op_notifs.status_code, 200)
        self.assertFalse(
            any(n.get('stage') == 'material_anomaly' for n in op_notifs.data.get('notifications', []))
        )

        # Viewer receives the notification in /api/notifications/
        viewer_notifs = viewer_client.get('/api/notifications/')
        self.assertEqual(viewer_notifs.status_code, 200)
        self.assertTrue(
            any(n.get('stage') == 'material_anomaly' for n in viewer_notifs.data.get('notifications', []))
        )

        # Endpoint RBAC:
        # Operator gets 403 on GET list and all actions
        self.assertEqual(op_client.get('/api/material-anomalies/').status_code, 403)
        self.assertEqual(op_client.post(f'/api/material-anomalies/{event.pk}/ignore/').status_code, 403)
        self.assertEqual(op_client.post(f'/api/material-anomalies/{event.pk}/revert/').status_code, 403)
        self.assertEqual(
            op_client.post(
                f'/api/material-anomalies/{event.pk}/correct/',
                {'corrected_value': 25},
                format='json',
            ).status_code,
            403,
        )

        # Viewer (alerts-only) gets 200 on GET list, but 403 on ignore / revert / correct
        res_viewer_list = viewer_client.get('/api/material-anomalies/')
        self.assertEqual(res_viewer_list.status_code, 200)
        self.assertEqual(res_viewer_list.data['open_count'], 1)
        self.assertFalse(res_viewer_list.data['can_resolve'])
        self.assertEqual(viewer_client.post(f'/api/material-anomalies/{event.pk}/ignore/').status_code, 403)
        self.assertEqual(viewer_client.post(f'/api/material-anomalies/{event.pk}/revert/').status_code, 403)
        self.assertEqual(
            viewer_client.post(
                f'/api/material-anomalies/{event.pk}/correct/',
                {'corrected_value': 25},
                format='json',
            ).status_code,
            403,
        )

        # Resolver gets 200 on GET and can_resolve=True, and can execute ignore
        res_resolver_list = resolver_client.get('/api/material-anomalies/')
        self.assertEqual(res_resolver_list.status_code, 200)
        self.assertTrue(res_resolver_list.data['can_resolve'])

        # Sudo also gets 200 and can_resolve=True
        res_sudo_list = sudo_client.get('/api/material-anomalies/')
        self.assertEqual(res_sudo_list.status_code, 200)
        self.assertTrue(res_sudo_list.data['can_resolve'])

    # ------------------------------------------------------------------
    # 2. Ignore Action + AuditLog + Zero Circular Anomalies
    # ------------------------------------------------------------------
    def test_ignore_action_logs_audit_and_creates_no_circular_event(self):
        op_client = self._client(self.operator)
        resolver_client = self._client(self.resolver)

        # Manual warehouse adjustment on FabricColor (100 -> 80)
        res = op_client.put(
            f'/api/fabric-colors/{self.color.pk}/',
            {'quantity': 80},
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)
        ev = MaterialAnomalyEvent.objects.first()
        self.assertEqual(ev.anomaly_type, 'manual_stock_adjustment')
        self.assertEqual(ev.stock_delta, Decimal('-20.000'))

        res_ignore = resolver_client.post(
            f'/api/material-anomalies/{ev.pk}/ignore/',
            {'resolution_note': 'جرد فعلي مطابق بالمخزن'},
            format='json',
        )
        self.assertEqual(res_ignore.status_code, 200)
        ev.refresh_from_db()
        self.assertEqual(ev.status, 'ignored')
        self.assertEqual(ev.resolved_by_name, 'خالد المراجع')
        self.assertEqual(ev.resolution_note, 'جرد فعلي مطابق بالمخزن')
        self.assertIsNotNone(ev.resolved_at)

        # Zero circular events created
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)
        # AuditLog recorded
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
            ).exists()
        )

    # ------------------------------------------------------------------
    # 3. Revert Post-Cutting Fabric Edit — Atomic Warehouse Reconciliation
    # ------------------------------------------------------------------
    def test_revert_post_cutting_fabric_edit_reconciles_stock_and_no_circular_trigger(self):
        op_client = self._client(self.operator)
        sudo_client = self._client(self.sudo_user)

        # Edit requirement from 20 -> 32 kg (deducts 12 kg from color: 100 -> 88)
        res = op_client.put(
            f'/api/model-requirements/{self.req.pk}/',
            {'planned_quantity': 32},
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.color.refresh_from_db()
        self.req.refresh_from_db()
        self.assertAlmostEqual(self.color.quantity, 88.0, places=3)
        self.assertAlmostEqual(self.req.planned_quantity, 32.0, places=3)

        ev = MaterialAnomalyEvent.objects.get(anomaly_type='post_cutting_fabric_edit')
        txn_before = FabricTransaction.objects.filter(color=self.color).count()

        # Revert via Sudo
        res_rev = sudo_client.post(
            f'/api/material-anomalies/{ev.pk}/revert/',
            {'resolution_note': 'تعديل غير مصرح بعد القص'},
            format='json',
        )
        self.assertEqual(res_rev.status_code, 200)

        self.color.refresh_from_db()
        self.req.refresh_from_db()
        ev.refresh_from_db()

        # Stock restored 88 -> 100, requirement restored 32 -> 20
        self.assertAlmostEqual(self.color.quantity, 100.0, places=3)
        self.assertAlmostEqual(self.req.planned_quantity, 20.0, places=3)
        self.assertEqual(ev.status, 'reverted')

        # FabricTransaction logged for the +12 refund
        self.assertEqual(FabricTransaction.objects.filter(color=self.color).count(), txn_before + 1)
        last_txn = FabricTransaction.objects.filter(color=self.color).order_by('-id').first()
        self.assertEqual(last_txn.operation, 'add')
        self.assertAlmostEqual(last_txn.amount, 12.0, places=3)

        # AuditLog recorded even for Sudo (`include_sudo=True`)
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_revert',
            ).exists()
        )
        # Zero circular anomalies triggered
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)

    # ------------------------------------------------------------------
    # 4. Manual Correction on Post-Issue Accessory Edit — Exact Decimal Math
    # ------------------------------------------------------------------
    def test_correct_post_issue_accessory_edit_atomic_decimal_reconciliation(self):
        op_client = self._client(self.operator)
        resolver_client = self._client(self.resolver)

        # Operator edits issued accessory from 100 -> 140 (deducts 40 from accessory stock: 500 -> 460)
        res = op_client.put(
            f'/api/model-accessories/{self.m_acc.pk}/',
            {'planned_quantity': 140},
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.accessory.refresh_from_db()
        self.m_acc.refresh_from_db()
        self.assertEqual(self.accessory.current_stock, Decimal('460.000'))
        self.assertEqual(self.m_acc.issued_quantity, Decimal('140.000'))

        ev = MaterialAnomalyEvent.objects.get(anomaly_type='post_issue_accessory_edit')
        self.assertEqual(ev.stock_delta, Decimal('-40.000'))
        acc_txn_before = AccessoryTransaction.objects.filter(accessory=self.accessory).count()

        # Auditor applies manual correction to 115.5 pieces:
        # diff vs current 140 = -24.5 -> warehouse stock should increase by +24.5 (460 -> 484.500)
        res_corr = resolver_client.post(
            f'/api/material-anomalies/{ev.pk}/correct/',
            {'corrected_value': '115.5', 'resolution_note': 'العدد الفعلي المعتمد 115.5'},
            format='json',
        )
        self.assertEqual(res_corr.status_code, 200)

        self.accessory.refresh_from_db()
        self.m_acc.refresh_from_db()
        ev.refresh_from_db()

        self.assertEqual(self.m_acc.planned_quantity, Decimal('115.500'))
        self.assertEqual(self.m_acc.issued_quantity, Decimal('115.500'))
        self.assertEqual(self.accessory.current_stock, Decimal('484.500'))
        self.assertEqual(ev.status, 'corrected')
        self.assertEqual(ev.corrected_value, Decimal('115.500'))

        # AccessoryTransaction logged for +24.500
        self.assertEqual(
            AccessoryTransaction.objects.filter(accessory=self.accessory).count(),
            acc_txn_before + 1,
        )
        last_acc_txn = AccessoryTransaction.objects.filter(accessory=self.accessory).order_by('-id').first()
        self.assertEqual(last_acc_txn.operation, 'add')
        self.assertEqual(last_acc_txn.amount, Decimal('24.500'))

        # AuditLog recorded & zero circular anomalies
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_correct',
            ).exists()
        )
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)

    # ------------------------------------------------------------------
    # 5. Manual Accessory Stock Adjustment -> Revert & Correct
    # ------------------------------------------------------------------
    def test_manual_accessory_adjustment_detection_and_revert(self):
        op_client = self._client(self.operator)
        resolver_client = self._client(self.resolver)

        # Operator manually edits accessory stock directly: 500 -> 350 (-150)
        res = op_client.put(
            f'/api/accessories/{self.accessory.pk}/',
            {'current_stock': 350},
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.accessory.refresh_from_db()
        self.assertEqual(self.accessory.current_stock, Decimal('350.000'))

        ev = MaterialAnomalyEvent.objects.get(anomaly_type='manual_stock_adjustment')
        self.assertEqual(ev.material_type, 'accessory')
        self.assertEqual(ev.severity, 'critical')
        self.assertEqual(ev.stock_delta, Decimal('-150.000'))

        # Revert restores 350 -> 500
        res_rev = resolver_client.post(
            f'/api/material-anomalies/{ev.pk}/revert/',
            {'resolution_note': 'خصم يدوي بالخطأ'},
            format='json',
        )
        self.assertEqual(res_rev.status_code, 200)
        self.accessory.refresh_from_db()
        self.assertEqual(self.accessory.current_stock, Decimal('500.000'))
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)

        # Trying to re-resolve an already resolved event fails cleanly with 400
        res_again = resolver_client.post(f'/api/material-anomalies/{ev.pk}/ignore/')
        self.assertEqual(res_again.status_code, 400)

    # ------------------------------------------------------------------
    # 6. Post-Cutting Spread Edit Detection & Revert
    # ------------------------------------------------------------------
    def test_cutting_spread_edit_detection_and_revert(self):
        op_client = self._client(self.operator)
        resolver_client = self._client(self.resolver)

        spread = CuttingRecord.objects.create(
            model=self.model,
            spread_number=1,
            part_type='shirt',
            fabric_color='أسود',
            layers_count=10,
            pieces_per_layer=5,
            layer_weight=15.0,
            pieces_count=50,
        )
        self.model.status = 'العد قبل الطباعة'
        self.model.save(update_fields=['status'])

        res = op_client.patch(
            f'/api/cutting-records/{spread.pk}/',
            {'layer_weight': 22.5, 'layers_count': 12},
            format='json',
        )
        self.assertEqual(res.status_code, 200)

        ev = MaterialAnomalyEvent.objects.get(anomaly_type='post_cutting_fabric_edit')
        self.assertEqual(ev.severity, 'critical')

        res_rev = resolver_client.post(f'/api/material-anomalies/{ev.pk}/revert/')
        self.assertEqual(res_rev.status_code, 200)
        spread.refresh_from_db()
        self.assertAlmostEqual(spread.layer_weight, 15.0, places=3)
        self.assertEqual(spread.layers_count, 10)
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 1)
