"""
Comprehensive tests for:
1) 3-Way Cutting Surplus & Remnant Disposition (trims_details / cutting_waste)
2) Periodic Physical Fabric Cycle Count / Scale Stocktake (GET & POST /api/fabric-cycle-counts/)
"""
from decimal import Decimal
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AuditLog,
    CuttingFabricDisposition,
    CuttingRecord,
    CuttingSpreadLayer,
    Fabric,
    FabricColor,
    FabricCycleCountItem,
    FabricCycleCountSession,
    FabricTransaction,
    MaterialAnomalyEvent,
    ModelItem,
    ModelRequirement,
    RANK_LEVEL_THREE,
    RANK_SUDO,
    Role,
    UserProfile,
)
from .services_fabric_ledger import compute_fabric_ledger_for_models


def _make_role(name, **perms):
    return Role.objects.create(
        name=name,
        permissions_json=perms,
        rank_level=RANK_LEVEL_THREE,
    )


def _make_user(username, role=None, is_sudo=False):
    user = UserProfile(
        username=username,
        real_name=username,
        role=role,
        is_sudo=is_sudo,
        rank_level=RANK_SUDO if is_sudo else RANK_LEVEL_THREE,
    )
    user.auth_token = f'tok-{username}'
    user.set_password('secret123')
    user.save()
    return user


def _auth_client(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
    return client


class CuttingFabricDispositionTests(TestCase):
    def setUp(self):
        self.cutting_role = _make_role('disp-cutting', cutting_view=True, cutting_edit=True)
        self.cutting_user = _make_user('disp-cutter', self.cutting_role)

        self.viewer_role = _make_role('disp-viewer', cutting_view=True, cutting_edit=False)
        self.viewer_user = _make_user('disp-viewer-u', self.viewer_role)

        self.admin_role = _make_role('disp-admin', manage_permissions=True)
        self.admin_user = _make_user('disp-admin-u', self.admin_role)

        self.sudo_user = _make_user('sudo-disp', is_sudo=True)

        self.fabric = Fabric.objects.create(name='ميلتون', unit='كجم')
        self.color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='BLK-01',
            color_name='أسود',
            quantity=50.0,
            price_per_unit=250.0,
        )
        self.model = ModelItem.objects.create(model_code='DISP-M1', status='في القص')
        self.req = ModelRequirement.objects.create(
            model=self.model,
            color=self.color,
            part_name='تيشرت',
            planned_quantity=20.0,
            unit_price_snapshot=Decimal('250.00'),
        )
        # Issued 20.0 kg to cutting
        FabricTransaction.objects.create(
            color=self.color,
            fabric=self.fabric,
            model=self.model,
            model_code_ref=self.model.model_code,
            operation='deduct',
            amount=20.0,
            unit_price_snapshot=Decimal('250.00'),
            notes='صرف خامات للقص',
        )
        # Cut 13.05 kg in a cutting spread -> open surplus is 6.95 kg
        spread = CuttingRecord.objects.create(
            model=self.model,
            spread_number=1,
            part_type='shirt',
            spreader_name='فراش 1',
            cutter_name='مقصدار 1',
            layers_count=10,
            pieces_per_layer=2,
            pieces_count=20,
            layer_weight=1.305,
        )
        CuttingSpreadLayer.objects.create(
            spread=spread,
            color_name='BLK-01 - أسود',
            layers_count=10,
            layer_weight=1.305,
            pieces_count=20,
        )

    def test_close_as_trims_and_waste_leaves_stock_unchanged_and_blocks_phantom_return(self):
        client = _auth_client(self.cutting_user)
        url = f'/api/models/{self.model.pk}/close-fabric-surplus/'
        initial_txn_count = FabricTransaction.objects.count()

        # 1) Close 5.0 kg as trims_details
        res1 = client.post(
            url,
            {
                'fabric_color_id': self.color.client_id,
                'disposition_type': 'trims_details',
                'weight_kg': '5.000',
                'note': 'شرايط أديداس',
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        self.assertAlmostEqual(res1.data['ledger']['trims_details_kg'], 5.0, places=3)
        self.assertAlmostEqual(res1.data['ledger']['cutting_waste_kg'], 0.0, places=3)
        self.assertAlmostEqual(res1.data['ledger']['returnable_surplus_kg'], 1.95, places=3)

        # Warehouse stock and FabricTransaction count must be completely unchanged!
        self.color.refresh_from_db()
        self.assertAlmostEqual(self.color.quantity, 50.0, places=3)
        self.assertEqual(FabricTransaction.objects.count(), initial_txn_count)

        # 2) Exceeding open surplus (2.5 > 1.95) -> HTTP 400
        res_exceed = client.post(
            url,
            {
                'fabric_color_id': self.color.client_id,
                'disposition_type': 'cutting_waste',
                'weight_kg': '2.500',
                'note': 'قصاقيص',
            },
            format='json',
        )
        self.assertEqual(res_exceed.status_code, status.HTTP_400_BAD_REQUEST)

        # 3) Close remaining 1.95 kg as cutting_waste -> surplus drops to 0
        res2 = client.post(
            url,
            {
                'fabric_color_id': self.color.client_id,
                'disposition_type': 'cutting_waste',
                'weight_kg': '1.950',
                'note': 'بواقي فرشة',
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)
        self.assertAlmostEqual(res2.data['ledger']['trims_details_kg'], 5.0, places=3)
        self.assertAlmostEqual(res2.data['ledger']['cutting_waste_kg'], 1.95, places=3)
        self.assertAlmostEqual(res2.data['ledger']['closed_disposition_kg'], 6.95, places=3)
        self.assertAlmostEqual(res2.data['ledger']['returnable_surplus_kg'], 0.0, places=3)
        self.assertEqual(len(res2.data['ledger']['dispositions']), 2)

        # Verify warehouse stock STILL untouched
        self.color.refresh_from_db()
        self.assertAlmostEqual(self.color.quantity, 50.0, places=3)
        self.assertEqual(FabricTransaction.objects.count(), initial_txn_count)

        # 4) Subsequent phantom return_fabric_to_warehouse MUST be blocked (HTTP 400)
        res_return = client.post(
            f'/api/models/{self.model.pk}/return_fabric_to_warehouse/',
            {
                'requirement_id': str(self.req.pk),
                'quantity': 1.0,
            },
            format='json',
        )
        self.assertEqual(res_return.status_code, status.HTTP_400_BAD_REQUEST)
        self.color.refresh_from_db()
        self.assertAlmostEqual(self.color.quantity, 50.0, places=3)

        # 5) Verify batched ledger service exposes exact fields
        ledger = compute_fabric_ledger_for_models([self.model.pk])
        entry = ledger[(self.model.pk, self.color.pk)]
        self.assertEqual(entry['trims_details_kg'], Decimal('5.000'))
        self.assertEqual(entry['cutting_waste_kg'], Decimal('1.950'))
        self.assertEqual(entry['closed_disposition_kg'], Decimal('6.950'))
        self.assertEqual(entry['returnable_surplus_kg'], Decimal('0.000'))

    def test_delete_disposition_rbac_and_sudo_audit_logging(self):
        # Sudo closes surplus -> must still write AuditLog (include_sudo=True)
        sudo_client = _auth_client(self.sudo_user)
        res = sudo_client.post(
            f'/api/models/{self.model.pk}/close-fabric-surplus/',
            {
                'fabric_color_id': self.color.pk,
                'disposition_type': 'trims_details',
                'weight_kg': '3.000',
                'note': 'بييه وكول',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        disp_id = res.data['disposition']['id']
        self.assertTrue(
            AuditLog.objects.filter(action_type='cutting_fabric_disposition').exists()
        )

        # Unauthorized viewer cannot delete -> 403
        viewer_client = _auth_client(self.viewer_user)
        res_forbidden = viewer_client.delete(
            f'/api/models/{self.model.pk}/close-fabric-surplus/{disp_id}/'
        )
        self.assertEqual(res_forbidden.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(CuttingFabricDisposition.objects.filter(pk=disp_id).exists())

        # Authorized cutting_edit user can undo/delete -> 200 and surplus reopens
        cutter_client = _auth_client(self.cutting_user)
        res_del = cutter_client.delete(
            f'/api/models/{self.model.pk}/close-fabric-surplus/{disp_id}/'
        )
        self.assertEqual(res_del.status_code, status.HTTP_200_OK)
        self.assertFalse(CuttingFabricDisposition.objects.filter(pk=disp_id).exists())
        self.assertAlmostEqual(res_del.data['ledger']['returnable_surplus_kg'], 6.95, places=3)
        self.assertTrue(
            AuditLog.objects.filter(action_type='cutting_fabric_disposition_delete').exists()
        )


class FabricCycleCountTests(TestCase):
    def setUp(self):
        self.wh_only_role = _make_role(
            'cc-wh-only',
            fabric_warehouse_view=True,
            fabric_warehouse_edit=True,
            fabric_cycle_count=False,
        )
        self.wh_only_user = _make_user('cc-wh-user', self.wh_only_role)

        self.cc_role = _make_role(
            'cc-authorized',
            fabric_warehouse_view=True,
            fabric_cycle_count=True,
        )
        self.cc_user = _make_user('cc-user', self.cc_role)

        self.sudo_user = _make_user('sudo-cc', is_sudo=True)

        self.fabric = Fabric.objects.create(name='سنجل ليكرا', unit='كجم')
        # Color A: 100 kg -> will have significant shortage (-6 kg = -6%) -> anomaly!
        self.color_a = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='WHT',
            color_name='أبيض',
            quantity=100.0,
            price_per_unit=200.0,
        )
        # Color B: 100 kg -> will have tiny shortage (-0.5 kg = -0.5%) -> NO anomaly!
        self.color_b = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='NVY',
            color_name='كحلي',
            quantity=100.0,
            price_per_unit=210.0,
        )
        # Color C: 50 kg -> will have positive surplus (+10 kg = +20%) -> NO anomaly!
        self.color_c = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='RED',
            color_name='أحمر',
            quantity=50.0,
            price_per_unit=220.0,
        )
        # Color D: 0 kg -> zero before, 0 actual -> zero variance (no transaction)
        self.color_d = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='GRY',
            color_name='رمادي',
            quantity=0.0,
            price_per_unit=190.0,
        )

    def test_rbac_blocks_unauthorized_user(self):
        unauth_client = _auth_client(self.wh_only_user)
        res_get = unauth_client.get('/api/fabric-cycle-counts/')
        self.assertEqual(res_get.status_code, status.HTTP_403_FORBIDDEN)

        res_post = unauth_client.post(
            '/api/fabric-cycle-counts/',
            {
                'title': 'جرد غير مصرح',
                'items': [{'fabric_color_id': self.color_a.client_id, 'actual_scale_kg': 90}],
            },
            format='json',
        )
        self.assertEqual(res_post.status_code, status.HTTP_403_FORBIDDEN)

    def test_validation_guards(self):
        client = _auth_client(self.cc_user)

        # Empty items -> 400
        res_empty = client.post('/api/fabric-cycle-counts/', {'items': []}, format='json')
        self.assertEqual(res_empty.status_code, status.HTTP_400_BAD_REQUEST)

        # Negative weight -> 400
        res_neg = client.post(
            '/api/fabric-cycle-counts/',
            {'items': [{'fabric_color_id': self.color_a.client_id, 'actual_scale_kg': -1}]},
            format='json',
        )
        self.assertEqual(res_neg.status_code, status.HTTP_400_BAD_REQUEST)

        # Duplicate fabric_color_id -> 400
        res_dup = client.post(
            '/api/fabric-cycle-counts/',
            {
                'items': [
                    {'fabric_color_id': self.color_a.client_id, 'actual_scale_kg': 95},
                    {'fabric_color_id': self.color_a.pk, 'actual_scale_kg': 96},
                ]
            },
            format='json',
        )
        self.assertEqual(res_dup.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cycle_count_commit_stock_transactions_anomalies_and_archive(self):
        client = _auth_client(self.cc_user)
        res = client.post(
            '/api/fabric-cycle-counts/',
            {
                'title': 'جرد الأسبوع الأول',
                'note': 'جرد فعلي على الميزان الرقمي',
                'items': [
                    {'fabric_color_id': self.color_a.client_id, 'actual_scale_kg': '94.000', 'note': 'عجز واضح'},
                    {'fabric_color_id': self.color_b.client_id, 'actual_scale_kg': '99.500'},
                    {'fabric_color_id': self.color_c.client_id, 'actual_scale_kg': '60.000'},
                    {'fabric_color_id': self.color_d.client_id, 'actual_scale_kg': '0'},
                ],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        data = res.data
        self.assertEqual(data['total_items_counted'], 4)
        self.assertEqual(data['items_with_variance'], 3)
        self.assertAlmostEqual(data['total_shortage_kg'], 6.5, places=3)
        self.assertAlmostEqual(data['total_surplus_kg'], 10.0, places=3)
        self.assertEqual(data['anomalies_created_count'], 1)

        # Stock balances atomically updated
        self.color_a.refresh_from_db()
        self.color_b.refresh_from_db()
        self.color_c.refresh_from_db()
        self.color_d.refresh_from_db()
        self.assertAlmostEqual(self.color_a.quantity, 94.0, places=3)
        self.assertAlmostEqual(self.color_b.quantity, 99.5, places=3)
        self.assertAlmostEqual(self.color_c.quantity, 60.0, places=3)
        self.assertAlmostEqual(self.color_d.quantity, 0.0, places=3)

        # Exactly 3 FabricTransactions created (A deduct 6, B deduct 0.5, C add 10; none for D)
        txns = list(FabricTransaction.objects.order_by('id'))
        self.assertEqual(len(txns), 3)
        self.assertEqual(txns[0].color_id, self.color_a.pk)
        self.assertEqual(txns[0].operation, 'deduct')
        self.assertAlmostEqual(txns[0].amount, 6.0, places=3)
        self.assertIn('تسوية جرد فعلي (ميزان) — جرد الأسبوع الأول', txns[0].notes)

        self.assertEqual(txns[1].color_id, self.color_b.pk)
        self.assertEqual(txns[1].operation, 'deduct')
        self.assertAlmostEqual(txns[1].amount, 0.5, places=3)

        self.assertEqual(txns[2].color_id, self.color_c.pk)
        self.assertEqual(txns[2].operation, 'add')
        self.assertAlmostEqual(txns[2].amount, 10.0, places=3)

        # Exactly ONE MaterialAnomalyEvent emitted — ONLY for Color A (significant shortage)
        anomalies = list(MaterialAnomalyEvent.objects.all())
        self.assertEqual(len(anomalies), 1)
        self.assertEqual(anomalies[0].anomaly_type, 'manual_stock_adjustment')
        self.assertEqual(anomalies[0].material_id_snapshot, str(self.color_a.pk))
        self.assertEqual(anomalies[0].stock_delta, Decimal('-6.000'))

        # AuditLog recorded
        self.assertTrue(AuditLog.objects.filter(action_type='fabric_cycle_count').exists())

        # GET /api/fabric-cycle-counts/ returns archived session with 4 items
        res_get = client.get('/api/fabric-cycle-counts/')
        self.assertEqual(res_get.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_get.data), 1)
        self.assertEqual(res_get.data[0]['title'], 'جرد الأسبوع الأول')
        self.assertEqual(len(res_get.data[0]['items']), 4)

    def test_sudo_cycle_count_writes_audit_log_and_triggers_pct_shortage_anomaly(self):
        # Color with 20 kg -> -0.5 kg is -2.5% (>= 2% threshold even though < 5 kg) -> anomaly!
        small_color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='YLW',
            color_name='أصفر',
            quantity=20.0,
        )
        sudo_client = _auth_client(self.sudo_user)
        res = sudo_client.post(
            '/api/fabric-cycle-counts/',
            {
                'title': 'جرد سريع Sudo',
                'items': [{'fabric_color_id': small_color.client_id, 'actual_scale_kg': '19.500'}],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['anomalies_created_count'], 1)
        self.assertTrue(
            AuditLog.objects.filter(
                action_type='fabric_cycle_count',
                target_name='جرد سريع Sudo',
            ).exists()
        )
        self.assertEqual(FabricCycleCountSession.objects.count(), 1)
        self.assertEqual(FabricCycleCountItem.objects.count(), 1)
