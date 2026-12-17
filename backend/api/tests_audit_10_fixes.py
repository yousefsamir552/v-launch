"""
Comprehensive tests for Prompt 2 of 2:
- Task 1: Unified 3-decimal (Decimal('0.001')) fabric & packaging precision + Decimal('0.01') stage costs
- Task 2: Model rollback & dynamic routing reset guards (sold blocker, DozenProductionRun/FinishedGoodsStock reversal,
          issued accessory refund, CuttingFabricDisposition deletion, packaging materials rollback crash fix)
- Task 3: HR Payroll unlock carryover debt cleanup & future-locked-month guard
- Task 4: Sales Return mixed discount percentage rejection
- Task 5: Empty-table sequential numbering lock & PostgreSQL locking hardening
- Task 6: Canonical permission classes (85/85 integrity) & catalog delete referential guards (Supplier/Workshop/SizeDef)
"""
from datetime import date
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.request import Request as DRFRequest
from rest_framework.test import APIClient, APIRequestFactory

from .models import (
    Accessory,
    AccessoryTransaction,
    AssemblyStageRecord,
    Customer,
    CuttingFabricDisposition,
    CuttingRecord,
    DozenProductionLog,
    DozenProductionRun,
    Fabric,
    FabricColor,
    FabricTransaction,
    FinishedGoodsStock,
    FinishingRecord,
    HRAttendanceRecord,
    HREmployee,
    HRJobTitle,
    HRLoan,
    HRPayrollSnapshot,
    Invoice,
    InvoiceItem,
    ModelAccessory,
    ModelItem,
    ModelRequirement,
    PackagingMaterialRule,
    PackagingMaterialSizeRule,
    PackagingMaterialTransaction,
    PrintDispatch,
    PurchaseRequest,
    Role,
    SewingDispatch,
    SizeDef,
    Supplier,
    UserProfile,
    Workshop,
    WorkshopEvaluation,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
)
from .permissions import (
    CanSendWhatsApp,
    CanViewAccessoryPrices,
    CanViewAssemblyPrices,
    CanViewFabricPrices,
    CanViewPrintingCosts,
    CanViewSewingPrices,
)
from .serializers import FabricColorSerializer
from .services_pipeline import refund_model_consumed_inventory, sync_reserved_quantities
from .services_rollback import build_rollback_preview, execute_model_stage_rollback
from .services_routing import RoutingValidationError, convert_legacy_model_to_dynamic_routing
from .services_stages import (
    calculate_model_packaging_materials,
    receive_assembly_stage_service,
    receive_model_from_sewing_service,
)


def _make_sudo(username='sudo', token='tok-sudo-audit10'):
    profile = UserProfile(
        username=username,
        real_name='المدير المطلق',
        is_sudo=True,
        auth_token=token,
    )
    profile.set_password('sudo123')
    profile.save()
    return profile


def _auth_client(profile):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
    return client


class FabricThreeDecimalPrecisionTests(TestCase):
    def setUp(self):
        self.sudo = _make_sudo()
        self.client = _auth_client(self.sudo)

    def test_add_deduct_issue_sync_and_refund_preserve_0001_precision(self):
        # 1. Add fabric & color with 3-decimal opening balance (10.125 kg)
        res = self.client.post(
            '/api/fabrics/add_fabric_or_color/',
            {
                'newFabricName': 'ميلتون فاخر',
                'unit': 'كيلو',
                'colorCode': 'M-001',
                'colorName': 'أسود',
                'quantity': '10.125',
                'pricePerUnit': '200',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertAlmostEqual(res.data['color']['quantity'], 10.125, places=4)

        col = FabricColor.objects.get(color_code='M-001')
        self.assertAlmostEqual(col.quantity, 10.125, places=4)
        open_txn = FabricTransaction.objects.get(color=col, operation='add')
        self.assertAlmostEqual(open_txn.amount, 10.125, places=4)

        # 2. Add another 0.005 kg -> 10.130 kg (previously rounded to 10.13 with 0.005 drift)
        res_add = self.client.post(
            '/api/fabrics/add_fabric_or_color/',
            {
                'fabricId': col.fabric.client_id,
                'colorCode': 'M-001',
                'quantity': '0.005',
            },
            format='json',
        )
        self.assertEqual(res_add.status_code, status.HTTP_200_OK)
        col.refresh_from_db()
        self.assertAlmostEqual(col.quantity, 10.13, places=4)

        # 3. Manual deduct 0.005 kg -> 10.125 kg
        res_ded = self.client.post(
            '/api/fabric-colors/record_transaction/',
            {
                'color_id': col.client_id,
                'operation': 'deduct',
                'amount': '0.005',
                'notes': 'خصم عينة 5 جرام',
            },
            format='json',
        )
        self.assertEqual(res_ded.status_code, status.HTTP_200_OK)
        col.refresh_from_db()
        self.assertAlmostEqual(col.quantity, 10.125, places=4)

        # 4. Reserve 2.375 kg on a Design model and verify sync_reserved_quantities keeps 0.001
        model = ModelItem.objects.create(
            model_code='MOD-3DEC-1',
            status='مرحلة التصميم',
            target_cut_quantity=50,
        )
        ModelRequirement.objects.create(
            model=model,
            color=col,
            part_name='تيشرت',
            planned_quantity=2.375,
        )
        sync_reserved_quantities()
        col.refresh_from_db()
        self.assertAlmostEqual(col.reserved_quantity, 2.375, places=4)
        rep = FabricColorSerializer(col).data
        self.assertAlmostEqual(rep['quantity'], 10.125, places=4)
        self.assertAlmostEqual(rep['reserved_quantity'], 2.375, places=4)

        # 5. Issue fabric to cutting -> 10.125 - 2.375 = 7.750 kg
        res_issue = self.client.post(
            f'/api/models/{model.client_id}/issue_fabric_to_cutting/',
            {},
            format='json',
        )
        self.assertEqual(res_issue.status_code, status.HTTP_200_OK)
        col.refresh_from_db()
        self.assertAlmostEqual(col.quantity, 7.75, places=4)
        self.assertAlmostEqual(col.reserved_quantity, 0.0, places=4)
        issue_txn = FabricTransaction.objects.filter(color=col, model=model, operation='deduct').first()
        self.assertIsNotNone(issue_txn)
        self.assertAlmostEqual(issue_txn.amount, 2.375, places=4)

        # 6. Refund consumed inventory -> back to exact 10.125 kg (no 0.005 rounding drift!)
        summary = refund_model_consumed_inventory(model, user_name='sudo')
        self.assertAlmostEqual(summary['fabric_total_quantity'], 2.375, places=4)
        col.refresh_from_db()
        self.assertAlmostEqual(col.quantity, 10.125, places=4)

    def test_stage_costs_and_packaging_math_use_decimal(self):
        size = SizeDef.objects.create(name='أطفال', values='2-4-6')
        model = ModelItem.objects.create(
            model_code='MOD-COST-DEC',
            status='في قسم المكن',
            size_category_id=size.client_id,
            total_cut_pieces=33,
            cut_shirt_pieces=33,
            garment_composition='tshirt_only',
            garment_parts=['shirt'],
        )
        sew = SewingDispatch.objects.create(
            model=model,
            piece_type='shirt',
            workshop_name='ورشة دقة',
            pieces_count=33,
            expected_delivery_date=date.today(),
            cost_per_piece=Decimal('12.35'),
        )
        receive_model_from_sewing_service(sew.pk, received_qty=33)
        sew.refresh_from_db()
        self.assertEqual(sew.total_cost, Decimal('407.55'))

        dest_rec = AssemblyStageRecord.objects.create(
            model=model,
            stage='dest',
            part_type='',
            entry_date=date.today(),
            cost_per_piece=Decimal('1.33'),
            expected_pieces=33,
        )
        receive_assembly_stage_service(dest_rec.pk, completed_pieces=33)
        dest_rec.refresh_from_db()
        self.assertEqual(dest_rec.total_cost, Decimal('43.89'))

        rule = PackagingMaterialRule.objects.create(
            material_key='test_poly_bag_3dec',
            name='أكياس اختبار',
            unit='كيلو',
            is_active=True,
        )
        PackagingMaterialSizeRule.objects.create(
            rule=rule,
            size_group_id=size.client_id,
            size_group_name='أطفال',
            consumption_per_piece=0.015,
            current_stock=1.0,
        )
        reqs = calculate_model_packaging_materials(model, sets_count=3)
        self.assertEqual(len(reqs), 1)
        self.assertAlmostEqual(reqs[0]['required'], 0.045, places=4)


class RollbackAndRoutingHardeningTests(TestCase):
    def setUp(self):
        self.sudo = _make_sudo(username='sudo_rb', token='tok-sudo-rb')
        self.client = _auth_client(self.sudo)

    def test_rollback_to_design_refunds_accessories_deletes_dispositions_and_refunds_packaging(self):
        fab = Fabric.objects.create(name='قطن سنجل', unit='كيلو')
        col = FabricColor.objects.create(fabric=fab, color_code='C-10', quantity=50.0, price_per_unit=180.0)
        acc = Accessory.objects.create(
            code='ACC-10',
            name='زرار لؤلؤي',
            unit='قطعة',
            current_stock=Decimal('80.000'),
            price_per_unit=Decimal('2.50'),
        )
        pack_rule = PackagingMaterialRule.objects.create(
            material_key='rb_bag_test',
            name='كيس تعبئة',
            unit='قطعة',
            is_active=True,
        )
        size_rule = PackagingMaterialSizeRule.objects.create(
            rule=pack_rule,
            size_group_id='',
            size_group_name='كل المقاسات',
            consumption_per_piece=1.0,
            price_per_unit=Decimal('0.75'),
            current_stock=40.0,
        )

        model = ModelItem.objects.create(
            model_code='MOD-RB-FULL',
            status='في التعبئة والتغليف',
            target_cut_quantity=100,
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            garment_composition='tshirt_only',
            garment_parts=['shirt'],
            part_stages={'shirt': 'packaging'},
        )
        ModelRequirement.objects.create(model=model, color=col, part_name='تيشرت', planned_quantity=10.125)
        m_acc = ModelAccessory.objects.create(
            model=model,
            accessory_id_ref=acc.client_id,
            accessory_code=acc.code,
            accessory_name=acc.name,
            planned_quantity=Decimal('20.250'),
            is_issued=True,
            issued_quantity=Decimal('20.250'),
            issued_to='ورشة المكن',
            issued_by='أمين المخزن',
        )
        # Simulated deductions
        FabricTransaction.objects.create(
            color=col, fabric=fab, model=model, model_code_ref=model.model_code,
            operation='deduct', amount=10.125,
        )
        AccessoryTransaction.objects.create(
            accessory=acc, accessory_code=acc.code, accessory_name=acc.name,
            operation='deduct', amount=Decimal('20.250'),
            model=model, model_code_ref=model.model_code,
        )
        PackagingMaterialTransaction.objects.create(
            size_rule=size_rule, operation='deduct', amount=12.5,
            price_per_unit=Decimal('0.75'), model=model, model_code_ref=model.model_code,
        )
        CuttingRecord.objects.create(
            model=model, spread_number=1, part_type='shirt', cutter_name='أحمد',
            pieces_count=100, layers_count=10, layer_weight=1.0,
        )
        CuttingFabricDisposition.objects.create(
            model=model, fabric_color=col, disposition_type='cutting_waste',
            weight_kg=Decimal('0.500'), note='هالك قص',
        )
        AssemblyStageRecord.objects.create(
            model=model, stage='packaging', part_type='', entry_date=date.today(),
            materials_deducted=True,
        )

        # Preview must NOT crash with AttributeError on size_label
        preview = build_rollback_preview(model)
        design_target = next(t for t in preview['available_targets'] if t['stage'] == 'design')
        self.assertEqual(len(design_target['impact']['accessory_refunds']), 1)
        self.assertEqual(len(design_target['impact']['packaging_material_refunds']), 1)
        self.assertEqual(design_target['impact']['packaging_material_refunds'][0]['size_label'], 'كل المقاسات')
        self.assertEqual(design_target['impact']['counts']['fabric_dispositions'], 1)

        # Execute rollback to design via API (must return 200, not 500!)
        res = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {'target_stage': 'design', 'reason': 'تعديل الباترون بالكامل'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        # Verify all 3 refunds + CuttingFabricDisposition deletion + ModelAccessory reset
        col.refresh_from_db()
        acc.refresh_from_db()
        m_acc.refresh_from_db()
        size_rule.refresh_from_db()
        self.assertAlmostEqual(col.quantity, 60.125, places=4)
        self.assertEqual(acc.current_stock, Decimal('100.250'))
        self.assertFalse(m_acc.is_issued)
        self.assertEqual(m_acc.issued_quantity, Decimal('0'))
        self.assertAlmostEqual(size_rule.current_stock, 52.5, places=4)
        self.assertEqual(CuttingFabricDisposition.objects.filter(model=model).count(), 0)
        self.assertTrue(
            PackagingMaterialTransaction.objects.filter(
                size_rule=size_rule, model=model, operation='add', amount=12.5
            ).exists()
        )

    def test_rollback_blocked_when_sold_and_reverses_finished_goods_when_unsold(self):
        model = ModelItem.objects.create(
            model_code='MOD-DOZEN-RB',
            status='مخزن الإنتاج التام',
            total_cut_pieces=24,
            cut_shirt_pieces=24,
            garment_composition='tshirt_only',
            garment_parts=['shirt'],
            part_stages={'shirt': 'completed'},
        )
        d_run = DozenProductionRun.objects.create(
            model=model,
            actual_pieces=24,
            completed_at=timezone.now(),
        )
        DozenProductionLog.objects.create(run=d_run, dozens_count=2, extra_pieces=0)
        fg = FinishedGoodsStock.objects.create(
            model=model,
            total_received_pieces=24,
            total_sold_pieces=12,
            unit_price=Decimal('150.00'),
        )
        customer = Customer.objects.create(name='عميل التراجع', discount_percentage=Decimal('10.00'))
        inv = Invoice.objects.create(
            invoice_number=1001,
            customer=customer,
            invoice_date=date.today(),
            subtotal=Decimal('1800.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('180.00'),
            total_amount=Decimal('1620.00'),
            total_items_count=1,
            total_pieces_count=12,
            status=Invoice.STATUS_ACTIVE,
        )
        InvoiceItem.objects.create(
            invoice=inv, line_number=1, model_item=model, model_code=model.model_code,
            quantity_pieces=12, unit_price=Decimal('150.00'), line_total=Decimal('1800.00'),
        )

        # 1. Preview exposes active sales & blocked_reason
        preview = build_rollback_preview(model)
        self.assertTrue(preview['has_active_sales'])
        self.assertEqual(preview['sold_pieces_count'], 12)
        self.assertTrue(all(t['blocked_reason'] for t in preview['available_targets']))

        # 2. Rollback via API is blocked with 400
        res_blocked = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {'target_stage': 'packaging', 'reason': 'تجربة تراجع لموديل مباع'},
            format='json',
        )
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)

        # 3. Dynamic routing reset_and_refund is also blocked
        routing_payload = {
            'groups': [{'temp_id': 'g1', 'name': 'تيشرت', 'garment_type': 'shirt'}],
            'pieces': [{
                'name': 'تيشرت',
                'group_temp_id': 'g1',
                'canvas_layout': {
                    'nodes': [{'id': 'n1', 'stage_key': 'design', 'x': 0, 'y': 0}],
                    'edges': [],
                },
            }],
        }
        with self.assertRaises(RoutingValidationError):
            convert_legacy_model_to_dynamic_routing(
                model, mode='reset_and_refund', routing_payload=routing_payload, profile=self.sudo
            )

        # 4. Cancel invoice & zero sold pieces -> rollback now succeeds and reverses FinishedGoodsStock + deletes DozenProductionRun
        inv.status = Invoice.STATUS_CANCELLED
        inv.save(update_fields=['status'])
        fg.total_sold_pieces = 0
        fg.save(update_fields=['total_sold_pieces'])

        res_ok = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {'target_stage': 'packaging', 'reason': 'إعادة تغليف بعد إلغاء الفاتورة'},
            format='json',
        )
        self.assertEqual(res_ok.status_code, status.HTTP_200_OK)
        fg.refresh_from_db()
        self.assertEqual(fg.total_received_pieces, 0)
        self.assertFalse(DozenProductionRun.objects.filter(model=model).exists())


class HRPayrollUnlockCarryoverCleanupTests(TestCase):
    def setUp(self):
        self.sudo = _make_sudo(username='sudo_hr', token='tok-sudo-hr')
        self.client = _auth_client(self.sudo)
        self.job = HRJobTitle.objects.create(title='عامل قص', department='cutting')
        self.emp = HREmployee.objects.create(
            name='محمود اختبار',
            job=self.job,
            monthly_salary=3000,
            hire_date=date(2025, 1, 1),
            rank_level=RANK_LEVEL_THREE,
        )
        # Create large loan in 2026-01 so net pay is negative and locking creates carryover_debt in 2026-02
        HRLoan.objects.create(
            employee=self.emp,
            date=date(2026, 1, 10),
            amount=4000,
            total_amount=4000,
            loan_kind='standard',
        )
        # Ensure employee has 1 attended day in Jan 2026 (earned_base < 4000 -> negative exact_net_pay)
        HRAttendanceRecord.objects.create(
            employee=self.emp,
            date=date(2026, 1, 5),
            status='present',
        )

    def test_lock_creates_carryover_and_unlock_deletes_it(self):
        res_lock = self.client.post(
            '/api/hr-payroll-snapshots/lock/',
            {'month': '2026-01'},
            format='json',
        )
        self.assertEqual(res_lock.status_code, status.HTTP_201_CREATED)
        carryovers = HRLoan.objects.filter(source_month='2026-01', loan_kind='carryover_debt')
        self.assertEqual(carryovers.count(), 1)
        self.assertEqual(carryovers.first().date, date(2026, 2, 1))

        # If a future month holding a carryover installment (e.g. 2026-03) is locked, unlock must be blocked
        HRLoan.objects.create(
            employee=self.emp,
            date=date(2026, 3, 1),
            amount=200,
            total_amount=200,
            loan_kind='carryover_debt',
            source_month='2026-01',
            installments_count=2,
            installment_number=2,
        )
        HRPayrollSnapshot.objects.create(month='2026-03', is_locked=True)
        res_blocked = self.client.post(
            '/api/hr-payroll-snapshots/unlock/',
            {'month': '2026-01'},
            format='json',
        )
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('2026-03', res_blocked.data['detail'])

        # Remove future lock -> unlock succeeds and deletes all carryover debts from 2026-01
        HRPayrollSnapshot.objects.filter(month='2026-03').delete()
        res_unlock = self.client.post(
            '/api/hr-payroll-snapshots/unlock/',
            {'month': '2026-01'},
            format='json',
        )
        self.assertEqual(res_unlock.status_code, status.HTTP_200_OK)
        self.assertEqual(res_unlock.data['deleted_carryover_debts'], 2)
        self.assertFalse(HRLoan.objects.filter(source_month='2026-01', loan_kind='carryover_debt').exists())
        self.assertFalse(HRPayrollSnapshot.objects.filter(month='2026-01').exists())


class SalesReturnMixedDiscountAndNumberingTests(TestCase):
    def setUp(self):
        self.sudo = _make_sudo(username='sudo_acc', token='tok-sudo-acc')
        self.client = _auth_client(self.sudo)
        self.customer = Customer.objects.create(name='شركة الأمل', discount_percentage=Decimal('10.00'))
        self.model_a = ModelItem.objects.create(model_code='MOD-RET-A', status='مخزن الإنتاج التام')
        self.model_b = ModelItem.objects.create(model_code='MOD-RET-B', status='مخزن الإنتاج التام')
        FinishedGoodsStock.objects.create(
            model=self.model_a, total_received_pieces=50, total_sold_pieces=0, unit_price=Decimal('100.00')
        )
        FinishedGoodsStock.objects.create(
            model=self.model_b, total_received_pieces=50, total_sold_pieces=0, unit_price=Decimal('200.00')
        )

    def test_empty_table_numbering_and_mixed_discount_sales_return_rejected(self):
        # 1. Invoice #1001 on completely empty table (10% discount)
        res1 = self.client.post(
            '/api/accounting/invoices/',
            {
                'customer_id': self.customer.client_id,
                'items': [{'model_id': self.model_a.client_id, 'quantity_pieces': 10}],
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res1.data['invoice_number'], 1001)

        # 2. Payment #5001 on completely empty table
        res_pay = self.client.post(
            '/api/accounting/payments/',
            {
                'customer_id': self.customer.client_id,
                'amount': '500.00',
                'payment_method': 'cash',
            },
            format='json',
        )
        self.assertEqual(res_pay.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_pay.data['payment_number'], 5001)

        # 3. Change customer discount to 20% and issue Invoice #1002 for model_b
        self.customer.discount_percentage = Decimal('20.00')
        self.customer.save(update_fields=['discount_percentage'])
        res2 = self.client.post(
            '/api/accounting/invoices/',
            {
                'customer_id': self.customer.client_id,
                'items': [{'model_id': self.model_b.client_id, 'quantity_pieces': 5}],
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res2.data['invoice_number'], 1002)

        # 4. Attempt single sales return mixing model_a (10%) and model_b (20%) -> 400 Bad Request
        res_mixed = self.client.post(
            '/api/accounting/returns/',
            {
                'customer_id': self.customer.client_id,
                'items': [
                    {'model_id': self.model_a.client_id, 'quantity_pieces': 2},
                    {'model_id': self.model_b.client_id, 'quantity_pieces': 1},
                ],
                'reason': 'مرتجع مختلط',
            },
            format='json',
        )
        self.assertEqual(res_mixed.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('MOD-RET-A', res_mixed.data['detail'])
        self.assertIn('MOD-RET-B', res_mixed.data['detail'])
        self.assertIn('10%', res_mixed.data['detail'])
        self.assertIn('20%', res_mixed.data['detail'])

        # 5. Single-discount return succeeds on empty returns table -> #2001
        res_ok = self.client.post(
            '/api/accounting/returns/',
            {
                'customer_id': self.customer.client_id,
                'items': [{'model_id': self.model_a.client_id, 'quantity_pieces': 2}],
                'reason': 'مرتجع سليم',
            },
            format='json',
        )
        self.assertEqual(res_ok.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_ok.data['return_number'], 2001)


class CatalogDeleteGuardsAndPermissionsTests(TestCase):
    def setUp(self):
        self.sudo = _make_sudo(username='sudo_cat', token='tok-sudo-cat')
        self.client = _auth_client(self.sudo)

    def test_supplier_delete_guard(self):
        sup_linked = Supplier.objects.create(name='مورد مرتبط')
        sup_free = Supplier.objects.create(name='مورد حر')
        PurchaseRequest.objects.create(item_name='خيط', supplier=sup_linked)

        res_blocked = self.client.delete(f'/api/suppliers/{sup_linked.client_id}/')
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(Supplier.objects.filter(pk=sup_linked.pk).exists())

        res_ok = self.client.delete(f'/api/suppliers/{sup_free.client_id}/')
        self.assertEqual(res_ok.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Supplier.objects.filter(pk=sup_free.pk).exists())

    def test_workshop_delete_guard_fk_and_name(self):
        ws_linked = Workshop.objects.create(name='ورشة النصر', workshop_type=['sewing'])
        ws_free = Workshop.objects.create(name='ورشة فارغة', workshop_type=['sewing'])
        model = ModelItem.objects.create(model_code='MOD-WS-GUARD')
        SewingDispatch.objects.create(
            model=model,
            workshop_name='ورشة النصر',
            pieces_count=10,
            expected_delivery_date=date.today(),
        )

        res_blocked = self.client.delete(f'/api/workshops/{ws_linked.client_id}/')
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(Workshop.objects.filter(pk=ws_linked.pk).exists())

        res_ok = self.client.delete(f'/api/workshops/{ws_free.client_id}/')
        self.assertEqual(res_ok.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Workshop.objects.filter(pk=ws_free.pk).exists())

    def test_sizedef_delete_guard(self):
        sz_linked = SizeDef.objects.create(name='مقاس شبابي', values='S-M-L')
        sz_free = SizeDef.objects.create(name='مقاس مؤقت', values='XS')
        ModelItem.objects.create(model_code='MOD-SZ-GUARD', size_category_id=sz_linked.client_id)

        res_blocked = self.client.delete(f'/api/sizes/{sz_linked.client_id}/')
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(SizeDef.objects.filter(pk=sz_linked.pk).exists())

        res_ok = self.client.delete(f'/api/sizes/{sz_free.client_id}/')
        self.assertEqual(res_ok.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(SizeDef.objects.filter(pk=sz_free.pk).exists())

    def test_canonical_permission_classes_and_87_matrix_integrity(self):
        # 87 / 87 canonical keys exact count check (including tasks_require_approval)
        base_perms = Role().get_permissions_dict()
        self.assertEqual(len(base_perms), 87)
        self.assertIn('tasks_require_approval', base_perms)
        self.assertFalse(base_perms['tasks_require_approval'])
        self.assertNotIn('can_view_fabric_prices', base_perms)
        self.assertNotIn('can_view_accessory_prices', base_perms)
        self.assertNotIn('can_send_whatsapp', base_perms)

        factory = APIRequestFactory()

        def _req(profile):
            req = DRFRequest(factory.get('/'))
            req.user_profile = profile
            return req

        # User with custom_permissions (canonical keys only)
        u_custom = UserProfile.objects.create(
            username='custom_perm_user',
            real_name='مستخدم مخصص',
            auth_token='tok-custom-perm',
            custom_permissions={
                'edit_fabric_prices': True,
                'view_accessory_prices': True,
                'edit_printing_prices': True,
                'edit_sewing_prices': True,
                'edit_assembly_prices': True,
                'send_whatsapp_requests': True,
            },
        )
        u_none = UserProfile.objects.create(
            username='no_perm_user',
            real_name='مستخدم بدون صلاحيات',
            auth_token='tok-no-perm',
            custom_permissions={},
        )

        for perm_cls in (
            CanViewFabricPrices,
            CanViewAccessoryPrices,
            CanViewPrintingCosts,
            CanViewSewingPrices,
            CanViewAssemblyPrices,
            CanSendWhatsApp,
        ):
            perm = perm_cls()
            self.assertTrue(perm.has_permission(_req(self.sudo), None), f'{perm_cls.__name__} must allow sudo')
            self.assertTrue(perm.has_permission(_req(u_custom), None), f'{perm_cls.__name__} must allow canonical custom_permissions')
            self.assertFalse(perm.has_permission(_req(u_none), None), f'{perm_cls.__name__} must deny unprivileged user')
