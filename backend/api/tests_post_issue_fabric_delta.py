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
