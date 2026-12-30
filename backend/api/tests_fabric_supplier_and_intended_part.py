"""اختبارات ربط وتعديل المورد على مستوى لون القماش (FabricColor) وتصنيف الاستخدام الغالب للخامة (Fabric.intended_part)."""
import uuid

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import AuditLog, Fabric, FabricColor, Role, Supplier, UserProfile


class FabricSupplierAndIntendedPartTests(TestCase):
    def setUp(self):
        self.role = Role.objects.create(
            name='مسؤول مخزن القماش',
            permissions_json={
                'fabric_warehouse_view': True,
                'fabric_warehouse_edit': True,
                'view_fabric_prices': True,
                'edit_fabric_prices': True,
            },
            rank_level=2,
        )
        self.user = UserProfile.objects.create(
            username='fabric_mgr_phase3',
            real_name='أمين مخزن القماش',
            role=self.role,
            rank_level=2,
            is_active=True,
            auth_token=f'tok-{uuid.uuid4().hex}',
        )
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.user.auth_token}')

        self.sup_a = Supplier.objects.create(name='مورد الأمل للنسيج', phone='01001112222')
        self.sup_b = Supplier.objects.create(name='شركة النور للأقمشة', phone='01003334444')

    def test_fabric_color_supplier_fallback_override_audit_and_clear(self):
        fabric = Fabric.objects.create(
            name='سنجل ليكرا قطن',
            unit='كيلو',
            supplier_id_ref=self.sup_a.client_id,
            intended_part='shirt',
        )
        color = FabricColor.objects.create(
            fabric=fabric,
            color_code='SM 26',
            color_name='أبيض قطني',
            hex_code='#ffffff',
            quantity=120.0,
            reserved_quantity=0.0,
        )

        # 1) Without color-level override -> falls back to parent Fabric supplier
        res_get = self.client.get(f'/api/fabric-colors/{color.client_id}/')
        self.assertEqual(res_get.status_code, status.HTTP_200_OK, res_get.data)
        self.assertEqual(res_get.data['supplier_id'], self.sup_a.client_id)
        self.assertEqual(res_get.data['own_supplier_id'], '')
        self.assertEqual(res_get.data['supplier_name'], 'مورد الأمل للنسيج')

        # 2) Override supplier on FabricColor via PATCH -> returns new supplier without mutating parent Fabric
        res_patch = self.client.patch(
            f'/api/fabric-colors/{color.client_id}/',
            {'supplier_id': self.sup_b.client_id},
            format='json',
        )
        self.assertEqual(res_patch.status_code, status.HTTP_200_OK, res_patch.data)
        self.assertEqual(res_patch.data['supplier_id'], self.sup_b.client_id)
        self.assertEqual(res_patch.data['own_supplier_id'], self.sup_b.client_id)
        self.assertEqual(res_patch.data['supplier_name'], 'شركة النور للأقمشة')

        color.refresh_from_db()
        fabric.refresh_from_db()
        self.assertEqual(color.supplier_id_ref, self.sup_b.client_id)
        self.assertEqual(fabric.supplier_id_ref, self.sup_a.client_id)

        # Verify AuditLog recorded the supplier change
        audit = AuditLog.objects.filter(
            section='مخزن القماش',
            action_type='update',
            target_name__icontains='SM 26',
        ).order_by('-id').first()
        self.assertIsNotNone(audit)
        self.assertTrue(
            any(ch.get('field') == 'supplier_id_ref' for ch in (audit.changes or [])),
            f'Expected supplier_id_ref in audit changes, got {audit.changes}',
        )

        # 3) Clear color supplier override -> falls back again to parent Fabric supplier
        res_clear = self.client.patch(
            f'/api/fabric-colors/{color.client_id}/',
            {'supplier_id': ''},
            format='json',
        )
        self.assertEqual(res_clear.status_code, status.HTTP_200_OK, res_clear.data)
        self.assertEqual(res_clear.data['own_supplier_id'], '')
        self.assertEqual(res_clear.data['supplier_id'], self.sup_a.client_id)
        self.assertEqual(res_clear.data['supplier_name'], 'مورد الأمل للنسيج')

    def test_fabric_intended_part_create_update_validation_and_add_or_color(self):
        # 1) Create Fabric with explicit intended_part='pants'
        create_res = self.client.post(
            '/api/fabrics/',
            {
                'name': 'ميلتون تقيل بنطلون',
                'unit': 'كيلو',
                'supplier_id': self.sup_a.client_id,
                'intended_part': 'pants',
            },
            format='json',
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
        self.assertEqual(create_res.data['intended_part'], 'pants')
        fab_id = create_res.data['id']

        # 2) Update existing Fabric intended_part via PATCH -> 'jacket'
        upd_res = self.client.patch(
            f'/api/fabrics/{fab_id}/',
            {'intended_part': 'jacket'},
            format='json',
        )
        self.assertEqual(upd_res.status_code, status.HTTP_200_OK, upd_res.data)
        self.assertEqual(upd_res.data['intended_part'], 'jacket')

        fab = Fabric.objects.get(client_id=fab_id)
        self.assertEqual(fab.intended_part, 'jacket')

        # 3) Invalid intended_part value must be rejected with 400
        bad_res = self.client.patch(
            f'/api/fabrics/{fab_id}/',
            {'intended_part': 'shoes'},
            format='json',
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 4) add_fabric_or_color saves intended_part on newly created Fabric and exposes it in /api/state/
        add_res = self.client.post(
            '/api/fabrics/add_fabric_or_color/',
            {
                'newFabricName': 'انترلوك تيشيرت صيفي',
                'unit': 'كيلو',
                'intended_part': 'shirt',
                'supplierId': self.sup_b.client_id,
                'colorCode': 'INT-10',
                'colorName': 'لبني فاتح',
                'hexCode': '#38bdf8',
                'quantity': 50,
            },
            format='json',
        )
        self.assertEqual(add_res.status_code, status.HTTP_200_OK, add_res.data)
        self.assertEqual(add_res.data['fabric']['intended_part'], 'shirt')
        self.assertEqual(add_res.data['color']['supplier_id'], self.sup_b.client_id)
        self.assertEqual(add_res.data['color']['supplier_name'], 'شركة النور للأقمشة')

        state_res = self.client.get('/api/state/')
        self.assertEqual(state_res.status_code, status.HTTP_200_OK)
        fab_row = next(
            (f for f in state_res.data.get('fabrics', []) if f.get('name') == 'انترلوك تيشيرت صيفي'),
            None,
        )
        self.assertIsNotNone(fab_row)
        self.assertEqual(fab_row['intended_part'], 'shirt')
