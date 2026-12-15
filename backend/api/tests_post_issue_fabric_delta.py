"""
Comprehensive verification tests for:
1. Pre-issue vs Post-issue Atomic Fabric Stock Delta (increase, decrease, add, delete, hard guards, safe refund cap).
2. Ledger-grounded Cutting Surplus (actual_net_issued_kg - actual_cut_kg) & phantom surplus rejection.
3. MaterialAnomalyEvent integration (`stock_delta_applied=True`, single event, clean revert/correct) & AuditLog (`include_sudo=True`).
4. Historical Fabric Discrepancy Scanner (`GET /api/material-anomalies/fabric-audit/`) &
   Atomic Reconciliation Tool (`POST /api/material-anomalies/fabric-audit/reconcile/`) for both
   `sync_to_planned` and `sync_to_actual_cut` (regular authorized users + Sudo + strict RBAC).
"""
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AuditLog,
    CuttingRecord,
    CuttingSpreadLayer,
    Fabric,
    FabricColor,
    FabricTransaction,
    MaterialAnomalyEvent,
    ModelItem,
    ModelRequirement,
    Role,
    UserProfile,
)


class PostIssueFabricDeltaAndLedgerTests(TestCase):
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

        # 2. Regular Design + Cutting user (NO anomaly permissions)
        self.designer_role = Role.objects.create(
            name='مسؤول تصميم وقص',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'cutting_view': True,
                'cutting_edit': True,
                'fabric_warehouse_view': True,
            },
        )
        self.designer = UserProfile.objects.create(
            username='designer_op',
            real_name='سالم المصمم',
            role=self.designer_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 3. Alerts-only viewer (material_anomaly_alerts ONLY)
        self.viewer_role = Role.objects.create(
            name='مراقب خامات فقط',
            permissions_json={
                'material_anomaly_alerts': True,
            },
        )
        self.viewer = UserProfile.objects.create(
            username='audit_viewer',
            real_name='منى المراقبة',
            role=self.viewer_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 4. Authorized anomaly resolver
        self.resolver_role = Role.objects.create(
            name='مصحح ومراجع خامات',
            permissions_json={
                'material_anomaly_alerts': True,
                'material_anomaly_resolve': True,
            },
        )
        self.resolver = UserProfile.objects.create(
            username='audit_resolver',
            real_name='خالد المراجع',
            role=self.resolver_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # Fabric & colors (mirroring Model 331 / SM12 scenario)
        self.fabric = Fabric.objects.create(name='ميلتون قطن', unit='كجم')
        self.color_sm12 = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='SM12',
            color_name='أبيض',
            quantity=300.0,
            price_per_unit=200.0,
        )
        self.color_sm15 = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='SM15',
            color_name='أسود',
            quantity=120.0,
            price_per_unit=210.0,
        )

    def _client(self, profile: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
        return c

    def _create_and_issue_model_331(self, initial_planned=102.0):
        """Creates Model 331 in Design, plans SM12, and issues to Cutting via the real endpoint."""
        model = ModelItem.objects.create(
            model_code='331',
            model_type='أولادي',
            status='مرحلة التصميم',
            target_cut_quantity=300,
        )
        req = ModelRequirement.objects.create(
            model=model,
            color=self.color_sm12,
            part_name='تيشرت - الجسم',
            planned_quantity=initial_planned,
            unit_price_snapshot=Decimal('200.00'),
        )
        client = self._client(self.designer)
        res = client.post(f'/api/models/{model.pk}/issue_fabric_to_cutting/', {}, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        model.refresh_from_db()
        self.color_sm12.refresh_from_db()
        return model, req

    def _add_cutting_spread(self, model, color_label='SM12 - أبيض', layers=63, layer_weight=2.35):
        spread = CuttingRecord.objects.create(
            model=model,
            spread_number=model.cutting_records.count() + 1,
            part_type='shirt',
            fabric_color=f'{color_label} ({layers} راق)',
            layers_count=layers,
            pieces_per_layer=4,
            layer_weight=layer_weight,
            pieces_count=layers * 4,
            cutter_name='أحمد',
            spreader_name='محمد',
        )
        CuttingSpreadLayer.objects.create(
            spread=spread,
            color_name=color_label,
            layers_count=layers,
            layer_weight=layer_weight,
            pieces_count=layers * 4,
        )
        return spread

    # ------------------------------------------------------------------
    # 1. Pre-Issue Edit: Zero Stock Delta & Zero Anomaly
    # ------------------------------------------------------------------
    def test_pre_issue_fabric_edit_creates_zero_transaction_delta(self):
        model = ModelItem.objects.create(
            model_code='PRE-100',
            status='مرحلة التصميم',
            target_cut_quantity=200,
        )
        req = ModelRequirement.objects.create(
            model=model,
            color=self.color_sm12,
            part_name='تيشرت',
            planned_quantity=102.0,
        )
        client = self._client(self.designer)
        res = client.post(
            f'/api/models/{model.pk}/update_plan/',
            {'reqQuantities': {str(req.pk): 155}},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        req.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 155.0, places=3)
        self.assertAlmostEqual(self.color_sm12.quantity, 300.0, places=3)
        self.assertAlmostEqual(self.color_sm12.reserved_quantity, 155.0, places=2)
        self.assertEqual(FabricTransaction.objects.count(), 0)
        self.assertEqual(MaterialAnomalyEvent.objects.count(), 0)

    # ------------------------------------------------------------------
    # 2. Post-Issue Increase (102 -> 155): Atomic -53 kg + Single Anomaly + AuditLog + Insufficient Stock Guard
    # ------------------------------------------------------------------
    def test_post_issue_increase_deducts_delta_logs_audit_and_rejects_shortage(self):
        model, req = self._create_and_issue_model_331(initial_planned=102.0)
        # Stock after initial issue: 300 - 102 = 198 kg
        self.assertAlmostEqual(self.color_sm12.quantity, 198.0, places=3)

        # Edit 102 -> 155 (+53 kg) via update_plan by regular design user
        client = self._client(self.designer)
        res = client.post(
            f'/api/models/{model.pk}/update_plan/',
            {'reqQuantities': {str(req.pk): 155}},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        req.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 155.0, places=3)
        self.assertAlmostEqual(self.color_sm12.quantity, 145.0, places=3)  # 198 - 53

        # Supplementary FabricTransaction created for +53 kg
        deduct_txns = list(
            FabricTransaction.objects.filter(
                model=model, color=self.color_sm12, operation='deduct'
            ).order_by('id')
        )
        self.assertEqual(len(deduct_txns), 2)
        self.assertAlmostEqual(deduct_txns[0].amount, 102.0, places=3)
        self.assertAlmostEqual(deduct_txns[1].amount, 53.0, places=3)
        self.assertIn('331', deduct_txns[1].notes)

        # Single MaterialAnomalyEvent emitted with required metadata
        events = list(MaterialAnomalyEvent.objects.filter(anomaly_type='post_cutting_fabric_edit'))
        self.assertEqual(len(events), 1)
        ev = events[0]
        self.assertEqual(ev.stock_delta, Decimal('-53.000'))
        self.assertTrue(ev.after_payload.get('stock_delta_applied'))
        self.assertAlmostEqual(ev.after_payload.get('stock_delta_kg'), -53.0, places=3)
        self.assertAlmostEqual(ev.after_payload.get('before_kg'), 102.0, places=3)
        self.assertAlmostEqual(ev.after_payload.get('after_kg'), 155.0, places=3)
        self.assertEqual(ev.after_payload.get('fabric_color_id'), self.color_sm12.pk)
        self.assertIn('SM12', ev.after_payload.get('fabric_color_label', ''))

        # AuditLog recorded for regular user
        self.assertTrue(
            AuditLog.objects.filter(target_name='331', section='مخزن القماش').exists()
        )

        # Insufficient stock check: remaining = 145 kg; trying to increase 155 -> 350 (+195 kg) -> HTTP 400
        txns_before = FabricTransaction.objects.count()
        anomalies_before = MaterialAnomalyEvent.objects.count()
        res_short = client.post(
            f'/api/models/{model.pk}/update_plan/',
            {'reqQuantities': {str(req.pk): 350}},
            format='json',
        )
        self.assertEqual(res_short.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('145', str(res_short.data))
        self.assertIn('195', str(res_short.data))

        req.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 155.0, places=3)
        self.assertAlmostEqual(self.color_sm12.quantity, 145.0, places=3)
        self.assertEqual(FabricTransaction.objects.count(), txns_before)
        self.assertEqual(MaterialAnomalyEvent.objects.count(), anomalies_before)

        # Sudo edit also logs AuditLog (include_sudo=True)
        sudo_client = self._client(self.sudo_user)
        audit_before = AuditLog.objects.count()
        res_sudo = sudo_client.patch(
            f'/api/model-requirements/{req.pk}/',
            {'planned_quantity': 160},
            format='json',
        )
        self.assertEqual(res_sudo.status_code, status.HTTP_200_OK)
        self.assertEqual(AuditLog.objects.count(), audit_before + 1)

    # ------------------------------------------------------------------
    # 3. Post-Issue Decrease: Refund, Hard Guard < actual_cut_kg, & Safe Refund Cap
    # ------------------------------------------------------------------
    def test_post_issue_decrease_refunds_guards_actual_cut_and_caps_historical_mismatch(self):
        model, req = self._create_and_issue_model_331(initial_planned=102.0)
        # Cut 60 kg (30 layers * 2.0 kg = 60 kg)
        self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=30, layer_weight=2.0)

        client = self._client(self.designer)

        # A) Attempt to decrease below actual_cut_kg (60 kg) -> 50 kg -> HTTP 400
        res_below_cut = client.patch(
            f'/api/model-requirements/{req.pk}/',
            {'planned_quantity': 50},
            format='json',
        )
        self.assertEqual(res_below_cut.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('60', str(res_below_cut.data))
        req.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 102.0, places=3)
        self.assertAlmostEqual(self.color_sm12.quantity, 198.0, places=3)

        # B) Valid decrease 102 -> 80 (>= 60 cut): refunds 22 kg cleanly (stock 198 -> 220)
        res_dec = client.patch(
            f'/api/model-requirements/{req.pk}/',
            {'planned_quantity': 80},
            format='json',
        )
        self.assertEqual(res_dec.status_code, status.HTTP_200_OK)
        req.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 80.0, places=3)
        self.assertAlmostEqual(self.color_sm12.quantity, 220.0, places=3)

        # C) Safe Refund Cap on historically mismatched model:
        # Simulate historical bug: planned_quantity bumped in DB to 155 while actual_net_issued = 80 (cut = 60)
        ModelRequirement.objects.filter(pk=req.pk).update(planned_quantity=155.0)
        # Decreasing 155 -> 120: raw delta = -35, but actual_net_issued(80) - max(120, 60) = -40 -> cap = 0!
        txns_before = FabricTransaction.objects.count()
        res_cap_zero = client.patch(
            f'/api/model-requirements/{req.pk}/',
            {'planned_quantity': 120},
            format='json',
        )
        self.assertEqual(res_cap_zero.status_code, status.HTTP_200_OK)
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 220.0, places=3)  # ZERO phantom refund!
        self.assertEqual(FabricTransaction.objects.count(), txns_before)

        # Decreasing 120 -> 70: raw delta = -50, safe cap = max(0, 80 - max(70, 60)) = 10 kg!
        res_cap_partial = client.patch(
            f'/api/model-requirements/{req.pk}/',
            {'planned_quantity': 70},
            format='json',
        )
        self.assertEqual(res_cap_partial.status_code, status.HTTP_200_OK)
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 230.0, places=3)  # +10 only, NOT +50!
        last_txn = FabricTransaction.objects.order_by('-id').first()
        self.assertEqual(last_txn.operation, 'add')
        self.assertAlmostEqual(last_txn.amount, 10.0, places=3)

    # ------------------------------------------------------------------
    # 4. Post-Issue Add New Color & Delete Guard (with vs without spreads)
    # ------------------------------------------------------------------
    def test_post_issue_add_color_deducts_and_delete_guards_spreads(self):
        model, req_sm12 = self._create_and_issue_model_331(initial_planned=102.0)
        self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=20, layer_weight=2.0)

        client = self._client(self.designer)

        # Adding SM15 (25 kg) post-issue deducts 25 kg from SM15 (120 -> 95)
        res_add = client.post(
            '/api/model-requirements/',
            {
                'model_id': model.pk,
                'color_id': self.color_sm15.pk,
                'part_name': 'بنطلون',
                'planned_quantity': 25,
            },
            format='json',
        )
        self.assertEqual(res_add.status_code, status.HTTP_201_CREATED)
        self.color_sm15.refresh_from_db()
        self.assertAlmostEqual(self.color_sm15.quantity, 95.0, places=3)
        req_sm15_id = res_add.data['id']

        # Attempting to delete SM12 (has cutting spreads: 40 kg cut) -> REJECTED HTTP 400
        res_del_cut = client.delete(f'/api/model-requirements/{req_sm12.pk}/')
        self.assertEqual(res_del_cut.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(ModelRequirement.objects.filter(pk=req_sm12.pk).exists())
        self.color_sm12.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 198.0, places=3)

        # Deleting SM15 (zero cutting spreads) -> SUCCEEDS and refunds 25 kg safely (95 -> 120)
        res_del_clean = client.delete(f'/api/model-requirements/{req_sm15_id}/')
        self.assertEqual(res_del_clean.status_code, status.HTTP_200_OK)
        self.color_sm15.refresh_from_db()
        self.assertAlmostEqual(self.color_sm15.quantity, 120.0, places=3)

    # ------------------------------------------------------------------
    # 5. Ledger-Grounded Cutting Surplus & Rejecting Phantom 6.95 kg Return (Model 331 Bug #2)
    # ------------------------------------------------------------------
    def test_cutting_surplus_uses_actual_ledger_and_rejects_phantom_return(self):
        model, req = self._create_and_issue_model_331(initial_planned=102.0)
        # Spread: 63 layers * 2.35 kg = 148.05 kg
        self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        # Simulate the historical bug: planned_quantity edited to 155 without FabricTransaction
        ModelRequirement.objects.filter(pk=req.pk).update(planned_quantity=155.0)

        client = self._client(self.designer)

        # Serialized requirement reflects ledger ground truth (102 issued, 148.05 cut, 0 returnable surplus!)
        res_req = client.get(f'/api/model-requirements/{req.pk}/')
        self.assertEqual(res_req.status_code, status.HTTP_200_OK)
        self.assertAlmostEqual(res_req.data['planned_quantity'], 155.0, places=2)
        self.assertAlmostEqual(res_req.data['actual_issued_kg'], 102.0, places=2)
        self.assertAlmostEqual(res_req.data['actual_cut_kg'], 148.05, places=2)
        self.assertAlmostEqual(res_req.data['returnable_surplus_kg'], 0.0, places=2)
        self.assertAlmostEqual(res_req.data['discrepancy_kg'], 53.0, places=2)

        # Attempt to return phantom 6.95 kg (155 - 148.05) -> REJECTED HTTP 400!
        res_ret = client.post(
            f'/api/models/{model.pk}/return_fabric_to_warehouse/',
            {'requirement_id': str(req.pk), 'quantity': 6.95},
            format='json',
        )
        self.assertEqual(res_ret.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('رقابة الخامات والانحرافات', str(res_ret.data.get('error', '')))
        self.assertEqual(res_ret.data.get('returnable_surplus_kg'), 0.0)

        # Warehouse stock and requirement untouched
        self.color_sm12.refresh_from_db()
        req.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 198.0, places=2)
        self.assertAlmostEqual(req.planned_quantity, 155.0, places=2)

    # ------------------------------------------------------------------
    # 6. Historical Fabric Discrepancy Scanner (GET fabric-audit) & RBAC
    # ------------------------------------------------------------------
    def test_fabric_audit_scanner_detects_discrepancies_and_enforces_rbac(self):
        # Model 331: issued 102, planned 155 (historical bug), cut 148.05 -> discrepancy = +53
        model_331, req_331 = self._create_and_issue_model_331(initial_planned=102.0)
        self._add_cutting_spread(model_331, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        ModelRequirement.objects.filter(pk=req_331.pk).update(planned_quantity=155.0)

        # Synced model (no discrepancy -> MUST NOT appear in audit rows)
        model_ok = ModelItem.objects.create(model_code='SYNCED-1', status='مرحلة التصميم', target_cut_quantity=100)
        ModelRequirement.objects.create(model=model_ok, color=self.color_sm15, part_name='تيشرت', planned_quantity=20.0)
        self.assertEqual(
            self._client(self.designer).post(f'/api/models/{model_ok.pk}/issue_fabric_to_cutting/', {}, format='json').status_code,
            200,
        )

        # RBAC: regular operator -> 403
        self.assertEqual(
            self._client(self.designer).get('/api/material-anomalies/fabric-audit/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # RBAC: alerts-only viewer -> 200 with can_resolve=False
        res_viewer = self._client(self.viewer).get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(res_viewer.status_code, status.HTTP_200_OK)
        self.assertFalse(res_viewer.data['can_resolve'])
        self.assertEqual(res_viewer.data['summary']['affected_models_count'], 1)
        self.assertEqual(res_viewer.data['summary']['affected_rows_count'], 1)
        self.assertAlmostEqual(res_viewer.data['summary']['total_under_deducted_kg'], 53.0, places=2)
        self.assertAlmostEqual(res_viewer.data['summary']['total_over_deducted_kg'], 0.0, places=2)

        row = res_viewer.data['rows'][0]
        self.assertEqual(row['model_code'], '331')
        self.assertEqual(row['color_code'], 'SM12')
        self.assertAlmostEqual(row['planned_kg'], 155.0, places=2)
        self.assertAlmostEqual(row['actual_issued_kg'], 102.0, places=2)
        self.assertAlmostEqual(row['actual_cut_kg'], 148.05, places=2)
        self.assertAlmostEqual(row['discrepancy_kg'], 53.0, places=2)
        self.assertAlmostEqual(row['cut_minus_issued_kg'], 46.05, places=2)
        self.assertAlmostEqual(row['fabric_remaining_kg'], 198.0, places=2)
        self.assertTrue(row['can_sync_to_actual_cut'])

        # RBAC: alerts-only viewer CANNOT reconcile -> 403
        res_viewer_rec = self._client(self.viewer).post(
            '/api/material-anomalies/fabric-audit/reconcile/',
            {
                'model_id': model_331.pk,
                'fabric_color_id': self.color_sm12.pk,
                'mode': 'sync_to_planned',
            },
            format='json',
        )
        self.assertEqual(res_viewer_rec.status_code, status.HTTP_403_FORBIDDEN)

        # Resolver & Sudo get 200 with can_resolve=True
        self.assertTrue(
            self._client(self.resolver).get('/api/material-anomalies/fabric-audit/').data['can_resolve']
        )
        self.assertTrue(
            self._client(self.sudo_user).get('/api/material-anomalies/fabric-audit/').data['can_resolve']
        )

    # ------------------------------------------------------------------
    # 7. Reconciliation Mode 1: `sync_to_planned` (Regular Resolver)
    # ------------------------------------------------------------------
    def test_reconcile_sync_to_planned_brings_ledger_into_exact_parity(self):
        model, req = self._create_and_issue_model_331(initial_planned=102.0)
        self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        ModelRequirement.objects.filter(pk=req.pk).update(planned_quantity=155.0)
        anomalies_before = MaterialAnomalyEvent.objects.count()

        res = self._client(self.resolver).post(
            '/api/material-anomalies/fabric-audit/reconcile/',
            {
                'model_id': model.client_id,
                'fabric_color_id': self.color_sm12.client_id,
                'mode': 'sync_to_planned',
                'note': 'اعتماد وزن التصميم 155 كجم',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertAlmostEqual(res.data['planned_kg'], 155.0, places=2)
        self.assertAlmostEqual(res.data['actual_issued_kg'], 155.0, places=2)
        self.assertAlmostEqual(res.data['discrepancy_kg'], 0.0, places=2)
        self.assertAlmostEqual(res.data['returnable_surplus_kg'], 6.95, places=2)  # Now genuine!

        self.color_sm12.refresh_from_db()
        req.refresh_from_db()
        self.assertAlmostEqual(req.planned_quantity, 155.0, places=2)
        self.assertAlmostEqual(self.color_sm12.quantity, 145.0, places=2)  # 198 - 53

        # Zero circular anomalies triggered
        self.assertEqual(MaterialAnomalyEvent.objects.count(), anomalies_before)

        # AuditLog recorded
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='fabric_ledger_reconcile',
            ).exists()
        )

        # Follow-up scan reports 0 discrepancies
        after_audit = self._client(self.resolver).get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(after_audit.data['summary']['affected_rows_count'], 0)

    # ------------------------------------------------------------------
    # 8. Reconciliation Mode 2: `sync_to_actual_cut` (Sudo + AuditLog include_sudo=True)
    # ------------------------------------------------------------------
    def test_reconcile_sync_to_actual_cut_with_sudo_zeroes_phantom_surplus(self):
        model, req = self._create_and_issue_model_331(initial_planned=102.0)
        # 63 * 2.35 = 148.05 kg cut
        self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        ModelRequirement.objects.filter(pk=req.pk).update(planned_quantity=155.0)
        anomalies_before = MaterialAnomalyEvent.objects.count()

        res = self._client(self.sudo_user).post(
            '/api/material-anomalies/fabric-audit/reconcile/',
            {
                'model_id': model.pk,
                'fabric_color_id': self.color_sm12.pk,
                'mode': 'sync_to_actual_cut',
                'note': 'تسوية على المقصوص الفعلي 148.05 كجم',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertAlmostEqual(res.data['planned_kg'], 148.05, places=2)
        self.assertAlmostEqual(res.data['actual_issued_kg'], 148.05, places=2)
        self.assertAlmostEqual(res.data['actual_cut_kg'], 148.05, places=2)
        self.assertAlmostEqual(res.data['discrepancy_kg'], 0.0, places=2)
        self.assertAlmostEqual(res.data['returnable_surplus_kg'], 0.0, places=2)

        self.color_sm12.refresh_from_db()
        req.refresh_from_db()
        # Stock: 198 - (148.05 - 102) = 198 - 46.05 = 151.95
        self.assertAlmostEqual(self.color_sm12.quantity, 151.95, places=2)
        self.assertAlmostEqual(req.planned_quantity, 148.05, places=2)

        # AuditLog recorded even for Sudo (`include_sudo=True`)
        self.assertTrue(
            AuditLog.objects.filter(
                section='رقابة الخامات والانحرافات',
                action_type='fabric_ledger_reconcile',
            ).exists()
        )
        # Zero circular anomalies triggered
        self.assertEqual(MaterialAnomalyEvent.objects.count(), anomalies_before)

        # Follow-up scan reports 0 discrepancies
        after_audit = self._client(self.sudo_user).get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(after_audit.data['summary']['affected_rows_count'], 0)

    # ------------------------------------------------------------------
    # 9. Regression: Editing Cutting Spread Immediately Updates actual_cut_kg in Fabric Audit
    # ------------------------------------------------------------------
    def test_editing_cutting_spread_weight_or_layers_immediately_updates_fabric_audit(self):
        # Model 642 scenario: planned=60, issued=60, spread entered in grams (63 layers * 900 = 56,700 kg!)
        model = ModelItem.objects.create(
            model_code='642',
            model_type='أولادي',
            status='مرحلة التصميم',
            target_cut_quantity=250,
        )
        ModelRequirement.objects.create(
            model=model,
            color=self.color_sm12,
            part_name='تيشرت',
            planned_quantity=60.0,
            unit_price_snapshot=Decimal('200.00'),
        )
        designer_client = self._client(self.designer)
        resolver_client = self._client(self.resolver)

        self.assertEqual(
            designer_client.post(f'/api/models/{model.pk}/issue_fabric_to_cutting/', {}, format='json').status_code,
            status.HTTP_200_OK,
        )
        spread = self._add_cutting_spread(model, color_label='SM12 - أبيض', layers=63, layer_weight=900.0)

        # Initial audit shows 56,700 kg cut (cutting-only mismatch!) + no-store Cache-Control
        res_before = resolver_client.get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(res_before.status_code, status.HTTP_200_OK)
        self.assertIn('no-store', res_before.get('Cache-Control', ''))
        rows_before = [r for r in res_before.data['rows'] if r['model_code'] == '642']
        self.assertEqual(len(rows_before), 1)
        self.assertAlmostEqual(rows_before[0]['actual_cut_kg'], 56700.0, places=2)
        self.assertFalse(rows_before[0]['has_design_mismatch'])
        self.assertTrue(rows_before[0]['has_cutting_mismatch'])
        self.assertEqual(rows_before[0]['discrepancy_sources'], ['cutting'])

        # Case A: Partial PATCH updating ONLY layer_weight (900 -> 0.9) without resending color_layers
        res_patch_weight = designer_client.patch(
            f'/api/cutting-records/{spread.pk}/',
            {'layer_weight': 0.9},
            format='json',
        )
        self.assertEqual(res_patch_weight.status_code, status.HTTP_200_OK)
        spread.refresh_from_db()
        child = spread.color_layers.first()
        self.assertAlmostEqual(spread.layer_weight, 0.9, places=3)
        self.assertAlmostEqual(child.layer_weight, 0.9, places=3)

        # Fabric audit immediately reflects 63 * 0.9 = 56.7 kg <= 60 kg issued -> row disappears cleanly!
        res_after_weight = resolver_client.get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(
            [r for r in res_after_weight.data['rows'] if r['model_code'] == '642'],
            [],
        )

        # Case B: Full PATCH updating per-color layer count (63 -> 100 layers * 0.9 = 90 kg > 60 issued)
        res_patch_layers = designer_client.patch(
            f'/api/cutting-records/{spread.pk}/',
            {
                'layer_weight': 0.9,
                'pieces_per_layer': 4,
                'color_layers': [
                    {'color_name': 'SM12 - أبيض', 'layers_count': 100, 'layer_weight': 0.9}
                ],
            },
            format='json',
        )
        self.assertEqual(res_patch_layers.status_code, status.HTTP_200_OK)
        res_after_layers = resolver_client.get('/api/material-anomalies/fabric-audit/')
        rows_after_layers = [r for r in res_after_layers.data['rows'] if r['model_code'] == '642']
        self.assertEqual(len(rows_after_layers), 1)
        self.assertAlmostEqual(rows_after_layers[0]['actual_cut_kg'], 90.0, places=2)
        self.assertAlmostEqual(rows_after_layers[0]['cut_vs_issued_diff_kg'], 30.0, places=2)

        # Case C: Anomaly Monitor manual correction on the cutting_record updates child layer_weight too
        cutting_event = MaterialAnomalyEvent.objects.filter(
            model_item=model,
            anomaly_type='post_cutting_fabric_edit',
            status='open',
        ).order_by('-id').first()
        self.assertIsNotNone(cutting_event)
        res_correct = resolver_client.post(
            f'/api/material-anomalies/{cutting_event.pk}/correct/',
            {'corrected_value': 0.5, 'resolution_note': 'تصحيح وزن الراق إلى 0.5 كجم'},
            format='json',
        )
        self.assertEqual(res_correct.status_code, status.HTTP_200_OK)
        spread.refresh_from_db()
        child = spread.color_layers.first()
        self.assertAlmostEqual(spread.layer_weight, 0.5, places=3)
        self.assertAlmostEqual(child.layer_weight, 0.5, places=3)
        # 100 * 0.5 = 50 kg <= 60 kg -> clean in fabric audit!
        res_after_correct = resolver_client.get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(
            [r for r in res_after_correct.data['rows'] if r['model_code'] == '642'],
            [],
        )

        # Case D: Pre-existing desynced DB row (CuttingRecord.layer_weight=0.55 vs stale child layer_weight=900)
        # Ledger must trust canonical CuttingRecord.layer_weight (100 * 0.55 = 55 kg <= 60 kg -> clean!)
        CuttingRecord.objects.filter(pk=spread.pk).update(layer_weight=0.55)
        CuttingSpreadLayer.objects.filter(spread=spread).update(layer_weight=900.0)
        res_desync = resolver_client.get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(
            [r for r in res_desync.data['rows'] if r['model_code'] == '642'],
            [],
        )

    # ------------------------------------------------------------------
    # 10. Discrepancy Classification Flags: Design-Only, Cutting-Only, & Combined
    # ------------------------------------------------------------------
    def test_fabric_audit_classifies_design_only_cutting_only_and_combined_discrepancies(self):
        designer_client = self._client(self.designer)

        # 1) Design-only discrepancy: planned=80, issued=50, cut=45 -> design diff +30, cut diff -5
        m_design = ModelItem.objects.create(model_code='DES-10', status='مرحلة التصميم', target_cut_quantity=100)
        req_des = ModelRequirement.objects.create(model=m_design, color=self.color_sm12, part_name='تيشرت', planned_quantity=50.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_design.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        self._add_cutting_spread(m_design, color_label='SM12 - أبيض', layers=30, layer_weight=1.5)  # 45 kg
        ModelRequirement.objects.filter(pk=req_des.pk).update(planned_quantity=80.0)

        # 2) Cutting-only discrepancy (gram typo): planned=25, issued=25, cut=25650 -> design diff 0, cut diff +25625
        m_cut = ModelItem.objects.create(model_code='CUT-20', status='مرحلة التصميم', target_cut_quantity=100)
        ModelRequirement.objects.create(model=m_cut, color=self.color_sm15, part_name='بنطلون', planned_quantity=25.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_cut.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        self._add_cutting_spread(m_cut, color_label='SM15 - أسود', layers=57, layer_weight=450.0)  # 25,650 kg

        # 3) Combined discrepancy (Model 331 style): planned=155, issued=102, cut=148.05 -> design diff +53, cut diff +46.05
        m_both, req_both = self._create_and_issue_model_331(initial_planned=102.0)
        self._add_cutting_spread(m_both, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        ModelRequirement.objects.filter(pk=req_both.pk).update(planned_quantity=155.0)

        res = self._client(self.resolver).get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        rows_by_code = {r['model_code']: r for r in res.data['rows']}
        self.assertEqual(set(rows_by_code.keys()), {'DES-10', 'CUT-20', '331'})

        # Verify Design-only row
        r_des = rows_by_code['DES-10']
        self.assertTrue(r_des['has_design_mismatch'])
        self.assertFalse(r_des['has_cutting_mismatch'])
        self.assertEqual(r_des['discrepancy_sources'], ['design'])
        self.assertAlmostEqual(r_des['design_vs_issued_diff_kg'], 30.0, places=2)
        self.assertAlmostEqual(r_des['cut_vs_issued_diff_kg'], -5.0, places=2)

        # Verify Cutting-only row
        r_cut = rows_by_code['CUT-20']
        self.assertFalse(r_cut['has_design_mismatch'])
        self.assertTrue(r_cut['has_cutting_mismatch'])
        self.assertEqual(r_cut['discrepancy_sources'], ['cutting'])
        self.assertAlmostEqual(r_cut['design_vs_issued_diff_kg'], 0.0, places=2)
        self.assertAlmostEqual(r_cut['cut_vs_issued_diff_kg'], 25625.0, places=2)

        # Verify Combined row
        r_both = rows_by_code['331']
        self.assertTrue(r_both['has_design_mismatch'])
        self.assertTrue(r_both['has_cutting_mismatch'])
        self.assertEqual(r_both['discrepancy_sources'], ['design', 'cutting'])
        self.assertAlmostEqual(r_both['design_vs_issued_diff_kg'], 53.0, places=2)
        self.assertAlmostEqual(r_both['cut_vs_issued_diff_kg'], 46.05, places=2)

        # Verify summary classification counts
        summary = res.data['summary']
        self.assertEqual(summary['affected_rows_count'], 3)
        self.assertEqual(summary['design_mismatch_rows_count'], 2)
        self.assertEqual(summary['cutting_mismatch_rows_count'], 2)
        self.assertAlmostEqual(summary['design_under_deducted_kg'], 83.0, places=2)  # 30 + 53
        self.assertAlmostEqual(summary['design_over_deducted_kg'], 0.0, places=2)
        self.assertAlmostEqual(summary['cutting_over_issued_kg'], 25671.05, places=2)  # 25625 + 46.05

    # ------------------------------------------------------------------
    # 11. Batch Auto-Reconciliation: `sync_to_planned` (Deduct + Refund) & RBAC
    # ------------------------------------------------------------------
    def test_batch_reconcile_sync_to_planned_and_rbac_validation(self):
        designer_client = self._client(self.designer)

        # Row 1 (Under-deducted): SM12 issued=100, planned=130 -> deduct +30 kg (300->200->170)
        m1 = ModelItem.objects.create(model_code='BATCH-P1', status='مرحلة التصميم', target_cut_quantity=100)
        req1 = ModelRequirement.objects.create(model=m1, color=self.color_sm12, part_name='تيشرت', planned_quantity=100.0)
        self.assertEqual(designer_client.post(f'/api/models/{m1.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        ModelRequirement.objects.filter(pk=req1.pk).update(planned_quantity=130.0)

        # Row 2 (Over-deducted): SM15 issued=60, planned=45, cut=40 -> refund 15 kg (120->60->75)
        m2 = ModelItem.objects.create(model_code='BATCH-P2', status='مرحلة التصميم', target_cut_quantity=100)
        req2 = ModelRequirement.objects.create(model=m2, color=self.color_sm15, part_name='بنطلون', planned_quantity=60.0)
        self.assertEqual(designer_client.post(f'/api/models/{m2.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        self._add_cutting_spread(m2, color_label='SM15 - أسود', layers=20, layer_weight=2.0)  # 40 kg
        ModelRequirement.objects.filter(pk=req2.pk).update(planned_quantity=45.0)

        payload = {
            'mode': 'sync_to_planned',
            'note': 'تسوية جماعية على التصميم',
            'items': [
                {'model_id': m1.client_id, 'fabric_color_id': self.color_sm12.client_id},
                {'model_id': m2.pk, 'fabric_color_id': self.color_sm15.pk},
            ],
        }

        # RBAC: regular designer -> 403
        self.assertEqual(
            designer_client.post('/api/material-anomalies/fabric-audit/reconcile-batch/', payload, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        # RBAC: alerts-only viewer -> 403
        self.assertEqual(
            self._client(self.viewer).post('/api/material-anomalies/fabric-audit/reconcile-batch/', payload, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Input validation: bad mode / empty items / > 500 items -> 400
        resolver_client = self._client(self.resolver)
        self.assertEqual(
            resolver_client.post('/api/material-anomalies/fabric-audit/reconcile-batch/', {'mode': 'bad', 'items': payload['items']}, format='json').status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            resolver_client.post('/api/material-anomalies/fabric-audit/reconcile-batch/', {'mode': 'sync_to_planned', 'items': []}, format='json').status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            resolver_client.post(
                '/api/material-anomalies/fabric-audit/reconcile-batch/',
                {'mode': 'sync_to_planned', 'items': [{'model_id': m1.pk, 'fabric_color_id': self.color_sm12.pk}] * 501},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Authorized resolver succeeds
        anomalies_before = MaterialAnomalyEvent.objects.count()
        audit_before = AuditLog.objects.filter(action_type='fabric_ledger_reconcile').count()
        res = resolver_client.post('/api/material-anomalies/fabric-audit/reconcile-batch/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['reconciled_count'], 2)
        self.assertEqual(res.data['skipped_count'], 0)
        self.assertEqual(Decimal(str(res.data['total_deducted_kg'])), Decimal('30'))
        self.assertEqual(Decimal(str(res.data['total_refunded_kg'])), Decimal('15'))
        self.assertEqual(len(res.data['reconciled']), 2)
        self.assertEqual(res.data['skipped'], [])

        self.color_sm12.refresh_from_db()
        self.color_sm15.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 170.0, places=3)
        self.assertAlmostEqual(self.color_sm15.quantity, 75.0, places=3)

        # Zero circular anomalies & 2 AuditLogs written
        self.assertEqual(MaterialAnomalyEvent.objects.count(), anomalies_before)
        self.assertEqual(
            AuditLog.objects.filter(action_type='fabric_ledger_reconcile').count(),
            audit_before + 2,
        )

        # Follow-up scan is completely clean
        after_audit = resolver_client.get('/api/material-anomalies/fabric-audit/')
        self.assertEqual(after_audit.data['summary']['affected_rows_count'], 0)

    # ------------------------------------------------------------------
    # 12. Batch Auto-Reconciliation: `sync_to_actual_cut` (Sudo + include_sudo=True)
    # ------------------------------------------------------------------
    def test_batch_reconcile_sync_to_actual_cut_with_sudo(self):
        designer_client = self._client(self.designer)

        # Row 1: SM12 issued=102, planned=155, cut=148.05 -> deduct 46.05 kg, planned -> 148.05
        m1, req1 = self._create_and_issue_model_331(initial_planned=102.0)
        self._add_cutting_spread(m1, color_label='SM12 - أبيض', layers=63, layer_weight=2.35)
        ModelRequirement.objects.filter(pk=req1.pk).update(planned_quantity=155.0)

        # Row 2: SM15 issued=50, planned=50, cut=35 -> refund 15 kg, planned -> 35
        m2 = ModelItem.objects.create(model_code='BATCH-C2', status='مرحلة التصميم', target_cut_quantity=100)
        req2 = ModelRequirement.objects.create(model=m2, color=self.color_sm15, part_name='بنطلون', planned_quantity=50.0)
        self.assertEqual(designer_client.post(f'/api/models/{m2.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        self._add_cutting_spread(m2, color_label='SM15 - أسود', layers=14, layer_weight=2.5)  # 35 kg
        ModelRequirement.objects.filter(pk=req2.pk).update(planned_quantity=40.0)  # make it show in audit

        anomalies_before = MaterialAnomalyEvent.objects.count()
        audit_before = AuditLog.objects.filter(action_type='fabric_ledger_reconcile').count()

        res = self._client(self.sudo_user).post(
            '/api/material-anomalies/fabric-audit/reconcile-batch/',
            {
                'mode': 'sync_to_actual_cut',
                'note': 'مراجعة قص فعلي بواسطة Sudo',
                'items': [
                    {'model_id': m1.pk, 'fabric_color_id': self.color_sm12.pk},
                    {'model_id': m2.pk, 'fabric_color_id': self.color_sm15.pk},
                ],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['reconciled_count'], 2)
        self.assertEqual(res.data['skipped_count'], 0)
        self.assertEqual(Decimal(str(res.data['total_deducted_kg'])), Decimal('46.05'))
        self.assertEqual(Decimal(str(res.data['total_refunded_kg'])), Decimal('15'))

        req1.refresh_from_db()
        req2.refresh_from_db()
        self.color_sm12.refresh_from_db()
        self.color_sm15.refresh_from_db()
        self.assertAlmostEqual(req1.planned_quantity, 148.05, places=2)
        self.assertAlmostEqual(req2.planned_quantity, 35.0, places=2)
        self.assertAlmostEqual(self.color_sm12.quantity, 151.95, places=2)  # 198 - 46.05
        self.assertAlmostEqual(self.color_sm15.quantity, 85.0, places=2)  # 70 + 15

        # Sudo still writes AuditLog (include_sudo=True) and triggers zero circular anomalies
        self.assertEqual(MaterialAnomalyEvent.objects.count(), anomalies_before)
        self.assertEqual(
            AuditLog.objects.filter(action_type='fabric_ledger_reconcile').count(),
            audit_before + 2,
        )

    # ------------------------------------------------------------------
    # 13. Batch Partial-Success Isolation (Per-Row Atomic Guardrails)
    # ------------------------------------------------------------------
    def test_batch_reconcile_partial_success_isolates_blocked_rows(self):
        designer_client = self._client(self.designer)

        # Scenario A: 1 valid row (SM12 +20 kg) + 1 insufficient-stock row (SM15 needs +500 kg, only 100 left)
        m_ok = ModelItem.objects.create(model_code='ISO-OK', status='مرحلة التصميم', target_cut_quantity=100)
        req_ok = ModelRequirement.objects.create(model=m_ok, color=self.color_sm12, part_name='تيشرت', planned_quantity=50.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_ok.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        ModelRequirement.objects.filter(pk=req_ok.pk).update(planned_quantity=70.0)  # +20 kg needed, stock=250 -> VALID

        m_short = ModelItem.objects.create(model_code='ISO-SHORT', status='مرحلة التصميم', target_cut_quantity=100)
        req_short = ModelRequirement.objects.create(model=m_short, color=self.color_sm15, part_name='بنطلون', planned_quantity=20.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_short.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        ModelRequirement.objects.filter(pk=req_short.pk).update(planned_quantity=520.0)  # +500 kg needed, stock=100 -> BLOCKED

        resolver_client = self._client(self.resolver)
        res_a = resolver_client.post(
            '/api/material-anomalies/fabric-audit/reconcile-batch/',
            {
                'mode': 'sync_to_planned',
                'items': [
                    {'model_id': m_short.pk, 'fabric_color_id': self.color_sm15.pk},
                    {'model_id': m_ok.pk, 'fabric_color_id': self.color_sm12.pk},
                ],
            },
            format='json',
        )
        self.assertEqual(res_a.status_code, status.HTTP_200_OK)
        self.assertEqual(res_a.data['reconciled_count'], 1)
        self.assertEqual(res_a.data['skipped_count'], 1)
        self.assertEqual(Decimal(str(res_a.data['total_deducted_kg'])), Decimal('20'))
        self.assertEqual(Decimal(str(res_a.data['total_refunded_kg'])), Decimal('0'))
        self.assertEqual(res_a.data['reconciled'][0]['model_code'], 'ISO-OK')
        self.assertEqual(res_a.data['skipped'][0]['model_code'], 'ISO-SHORT')
        self.assertIn('غير كافٍ', res_a.data['skipped'][0]['reason'])

        # Valid row committed, blocked row untouched
        self.color_sm12.refresh_from_db()
        self.color_sm15.refresh_from_db()
        self.assertAlmostEqual(self.color_sm12.quantity, 230.0, places=3)  # 250 - 20
        self.assertAlmostEqual(self.color_sm15.quantity, 100.0, places=3)  # untouched

        # Scenario B: sync_to_planned with 1 valid row + 1 blocked row (planned_kg < actual_cut_kg)
        m_valid2 = ModelItem.objects.create(model_code='ISO-OK2', status='مرحلة التصميم', target_cut_quantity=100)
        req_valid2 = ModelRequirement.objects.create(model=m_valid2, color=self.color_sm12, part_name='تيشرت', planned_quantity=30.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_valid2.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        ModelRequirement.objects.filter(pk=req_valid2.pk).update(planned_quantity=40.0)  # +10 kg -> VALID

        m_below_cut = ModelItem.objects.create(model_code='ISO-CUTGUARD', status='مرحلة التصميم', target_cut_quantity=100)
        req_bc = ModelRequirement.objects.create(model=m_below_cut, color=self.color_sm15, part_name='بنطلون', planned_quantity=50.0)
        self.assertEqual(designer_client.post(f'/api/models/{m_below_cut.pk}/issue_fabric_to_cutting/', {}, format='json').status_code, 200)
        self._add_cutting_spread(m_below_cut, color_label='SM15 - أسود', layers=20, layer_weight=2.0)  # 40 kg cut
        ModelRequirement.objects.filter(pk=req_bc.pk).update(planned_quantity=30.0)  # planned 30 < cut 40 -> BLOCKED

        res_b = resolver_client.post(
            '/api/material-anomalies/fabric-audit/reconcile-batch/',
            {
                'mode': 'sync_to_planned',
                'items': [
                    {'model_id': m_below_cut.pk, 'fabric_color_id': self.color_sm15.pk},
                    {'model_id': m_valid2.pk, 'fabric_color_id': self.color_sm12.pk},
                ],
            },
            format='json',
        )
        self.assertEqual(res_b.status_code, status.HTTP_200_OK)
        self.assertEqual(res_b.data['reconciled_count'], 1)
        self.assertEqual(res_b.data['skipped_count'], 1)
        self.assertEqual(res_b.data['reconciled'][0]['model_code'], 'ISO-OK2')
        self.assertEqual(res_b.data['skipped'][0]['model_code'], 'ISO-CUTGUARD')
        self.assertIn('أقل من المقصوص فعلياً', res_b.data['skipped'][0]['reason'])

        # Scenario C: sync_to_actual_cut with 1 valid row + 1 blocked row (actual_cut_kg == 0)
        res_c = resolver_client.post(
            '/api/material-anomalies/fabric-audit/reconcile-batch/',
            {
                'mode': 'sync_to_actual_cut',
                'items': [
                    {'model_id': m_short.pk, 'fabric_color_id': self.color_sm15.pk},  # 0 cut -> BLOCKED
                    {'model_id': m_below_cut.pk, 'fabric_color_id': self.color_sm15.pk},  # 40 cut, 50 issued -> refund 10 -> VALID
                ],
            },
            format='json',
        )
        self.assertEqual(res_c.status_code, status.HTTP_200_OK)
        self.assertEqual(res_c.data['reconciled_count'], 1)
        self.assertEqual(res_c.data['skipped_count'], 1)
        self.assertEqual(res_c.data['reconciled'][0]['model_code'], 'ISO-CUTGUARD')
        self.assertEqual(res_c.data['skipped'][0]['model_code'], 'ISO-SHORT')
        self.assertIn('لعدم وجود فرشات قص', res_c.data['skipped'][0]['reason'])
        self.assertEqual(Decimal(str(res_c.data['total_refunded_kg'])), Decimal('10'))
