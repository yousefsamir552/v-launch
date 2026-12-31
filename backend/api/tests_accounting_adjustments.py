"""
اختبارات شاملة لقسم الحسابات — المرحلة 4 من 4 (الخصومات والتسويات):
- حاسبة المحاكاة (What-If) عبر `/api/accounting/adjustments/simulate-discount/` بدون أي تعديل على قاعدة البيانات.
- تطبيق تغيير الخصم: على الفواتير الجديدة فقط (`future_only`) أو إصدار إشعار خصم بأثر رجعي
  (`retroactive_credit_note`) مع بقاء الفواتير القديمة سليمة تماماً دون أي تغيير.
- كسر الموسم (جرد بضاعة العميل) + استعلام الموديلات المشتراة للعميل في الموسم
  (`/api/accounting/adjustments/customer-purchased-models/`).
- العيديات والحوافز الموسمية + استعلام تاريخ التسويات والعيديات عبر جميع المواسم
  (`/api/accounting/adjustments/customer-history/`).
- انعكاس التسويات بدقة على رصيد العميل وكشف حسابه ومعاينة وتنفيذ تقفيل الموسم وترحيل الأرصدة.
- إلغاء الإشعار في الموسم المفتوح، منع الإنشاء/الإلغاء في موسم مقفل (400)، الصلاحيات، وقواعد PostgreSQL FOR UPDATE.
"""
from datetime import date, timedelta
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AccountingSeason,
    Customer,
    CustomerAdjustment,
    CustomerPayment,
    CustomerSeasonOpeningBalance,
    FactoryBrand,
    FinishedGoodsStock,
    Invoice,
    InvoiceItem,
    ModelItem,
    Role,
    SalesReturnInvoice,
    SalesReturnItem,
    UserProfile,
)
from .tests_phase1_2_production_auth_and_pg_safety import (
    enforce_postgresql_for_update_rules,
)


class AccountingAdjustmentsTests(TestCase):
    def setUp(self):
        self.acc_role = Role.objects.create(
            name='محاسب خصومات وتسويات',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.acc_user = UserProfile.objects.create(
            username='adj_acc',
            real_name='طارق المحاسب',
            role=self.acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.no_cancel_role = Role.objects.create(
            name='محاسب بدون إلغاء',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': False,
            },
        )
        self.no_cancel_user = UserProfile.objects.create(
            username='adj_no_cancel',
            real_name='عمرو محاسب',
            role=self.no_cancel_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.denied_role = Role.objects.create(
            name='بدون حسابات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': False,
            },
        )
        self.denied_user = UserProfile.objects.create(
            username='adj_denied',
            real_name='مستخدم غير مخول',
            role=self.denied_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.client_acc = APIClient()
        self.client_acc.credentials(HTTP_AUTHORIZATION=f'Bearer {self.acc_user.auth_token}')

        self.client_no_cancel = APIClient()
        self.client_no_cancel.credentials(
            HTTP_AUTHORIZATION=f'Bearer {self.no_cancel_user.auth_token}'
        )

        self.client_denied = APIClient()
        self.client_denied.credentials(
            HTTP_AUTHORIZATION=f'Bearer {self.denied_user.auth_token}'
        )

        self.season_old = AccountingSeason.objects.create(
            name='موسم صيف 2025 القديم',
            start_date=date.today() - timedelta(days=200),
            end_date=date.today() - timedelta(days=50),
            status=AccountingSeason.STATUS_CLOSED,
            is_current=False,
            created_by=self.acc_user,
        )
        self.season_open = AccountingSeason.objects.create(
            name='موسم شتاء 2026 المفتوح',
            start_date=date.today() - timedelta(days=30),
            status=AccountingSeason.STATUS_OPEN,
            is_current=True,
            created_by=self.acc_user,
        )

        self.factory = FactoryBrand.objects.create(name='براند جونيور')
        self.model_a = ModelItem.objects.create(
            model_code='M-101',
            model_type='تيشيرت قطن',
            target_cut_quantity=500,
            factory=self.factory,
        )
        self.model_b = ModelItem.objects.create(
            model_code='M-202',
            model_type='سويت شيرت شتوي',
            target_cut_quantity=300,
            factory=self.factory,
        )
        FinishedGoodsStock.objects.create(
            model=self.model_a,
            total_received_pieces=500,
            total_sold_pieces=0,
            unit_price=Decimal('100.00'),
            description='تيشيرت قطن فاخر',
        )
        FinishedGoodsStock.objects.create(
            model=self.model_b,
            total_received_pieces=300,
            total_sold_pieces=0,
            unit_price=Decimal('200.00'),
            description='سويت شيرت شتوي تقيل',
        )

        self.customer = Customer.objects.create(
            name='محلات النور للملابس',
            discount_percentage=Decimal('5.00'),
            phone='01012345678',
            address='القاهرة - العتبة',
            created_by=self.acc_user,
        )

        # رصيد أول مدة 1,000.00 في الموسم المفتوح
        CustomerSeasonOpeningBalance.objects.create(
            season=self.season_open,
            customer=self.customer,
            opening_balance=Decimal('1000.00'),
            carried_from_season=self.season_old,
            notes='مرحّل من الموسم السابق',
        )

        # فاتورة 1001: 100 قطعة من M-101 بسعر 100 = 10,000 قبل الخصم، خصم 5% = 500، الصافي = 9,500
        self.inv1 = Invoice.objects.create(
            invoice_number=1001,
            customer=self.customer,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=20),
            subtotal=Decimal('10000.00'),
            discount_percentage=Decimal('5.00'),
            discount_amount=Decimal('500.00'),
            total_amount=Decimal('9500.00'),
            total_items_count=1,
            total_pieces_count=100,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        InvoiceItem.objects.create(
            invoice=self.inv1,
            line_number=1,
            model_item=self.model_a,
            model_code='M-101',
            description='تيشيرت قطن فاخر',
            quantity_pieces=100,
            unit_price=Decimal('100.00'),
            line_total=Decimal('10000.00'),
        )

        # فاتورة 1002: 50 قطعة من M-202 بسعر 200 = 10,000 قبل الخصم، خصم 5% = 500، الصافي = 9,500
        self.inv2 = Invoice.objects.create(
            invoice_number=1002,
            customer=self.customer,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=10),
            subtotal=Decimal('10000.00'),
            discount_percentage=Decimal('5.00'),
            discount_amount=Decimal('500.00'),
            total_amount=Decimal('9500.00'),
            total_items_count=1,
            total_pieces_count=50,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        InvoiceItem.objects.create(
            invoice=self.inv2,
            line_number=1,
            model_item=self.model_b,
            model_code='M-202',
            description='سويت شيرت شتوي تقيل',
            quantity_pieces=50,
            unit_price=Decimal('200.00'),
            line_total=Decimal('10000.00'),
        )

        # مرتجع 2001: 10 قطع من M-101 بسعر 100 (خصم 5%) = صافي 950
        self.ret1 = SalesReturnInvoice.objects.create(
            return_number=2001,
            customer=self.customer,
            season=self.season_open,
            factory=self.factory,
            return_date=date.today() - timedelta(days=8),
            subtotal=Decimal('1000.00'),
            discount_percentage=Decimal('5.00'),
            discount_amount=Decimal('50.00'),
            total_amount=Decimal('950.00'),
            total_items_count=1,
            total_pieces_count=10,
            status=SalesReturnInvoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        SalesReturnItem.objects.create(
            sales_return=self.ret1,
            line_number=1,
            model_item=self.model_a,
            model_code='M-101',
            description='تيشيرت قطن فاخر',
            quantity_pieces=10,
            unit_price=Decimal('100.00'),
            line_total=Decimal('1000.00'),
        )

        # دفعة 5001 بقيمة 5,000.00
        self.pay1 = CustomerPayment.objects.create(
            payment_number=5001,
            customer=self.customer,
            season=self.season_open,
            payment_date=date.today() - timedelta(days=5),
            amount=Decimal('5000.00'),
            payment_method=CustomerPayment.METHOD_CASH,
            status=CustomerPayment.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        # الرصيد الأساسي قبل أي تسويات:
        # 1,000 (أول مدة) + 19,000 (فواتير) - 950 (مرتجع) - 5,000 (دفعة) = 14,050.00

    def test_simulate_discount_is_purely_read_only_and_accurate(self):
        """حاسبة المحاكاة What-If تحسب الفروق بدقة دون تعديل قاعدة البيانات مطلقاً."""
        inv1_before = (
            self.inv1.subtotal,
            self.inv1.discount_percentage,
            self.inv1.discount_amount,
            self.inv1.total_amount,
        )
        cust_disc_before = self.customer.discount_percentage

        res = self.client_acc.post(
            '/api/accounting/adjustments/simulate-discount/',
            {
                'customer_id': self.customer.client_id,
                'season_id': self.season_open.client_id,
                'test_percentages': [5, 10, 15],
            },
            format='json',
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()

        self.assertEqual(body['current_summary']['current_balance'], 14050.0)
        self.assertEqual(body['scope_summary']['invoices_count'], 2)
        self.assertEqual(body['scope_summary']['subtotal'], 20000.0)
        # استبعاد مرتجع ret1 (1,000 قبل الخصم / 50 خصم) من الوعاء المؤهل -> صافي الوعاء = 19,000
        self.assertEqual(body['total_returns_subtotal'], 1000.0)
        self.assertEqual(body['net_eligible_subtotal'], 19000.0)
        self.assertEqual(body['scope_summary']['total_returns_subtotal'], 1000.0)
        self.assertEqual(body['scope_summary']['net_eligible_subtotal'], 19000.0)
        self.assertEqual(body['scope_summary']['current_discount_amount'], 950.0)
        self.assertEqual(body['scope_summary']['current_net_total'], 18050.0)

        comparisons = {c['test_percentage']: c for c in body['comparisons']}
        # عند 5%: فرق = 0، الرصيد = 14,050
        self.assertEqual(comparisons[5.0]['proposed_discount_amount'], 950.0)
        self.assertEqual(comparisons[5.0]['discount_difference'], 0.0)
        self.assertEqual(comparisons[5.0]['projected_balance'], 14050.0)
        # عند 10%: الخصم المقترح 1,900 (على الوعاء المؤهل 19,000)، الفرق 950، الرصيد المتوقع 13,100
        self.assertEqual(comparisons[10.0]['proposed_discount_amount'], 1900.0)
        self.assertEqual(comparisons[10.0]['discount_difference'], 950.0)
        self.assertEqual(comparisons[10.0]['projected_balance'], 13100.0)
        # عند 15%: الخصم المقترح 2,850، الفرق 1,900، الرصيد المتوقع 12,150
        self.assertEqual(comparisons[15.0]['proposed_discount_amount'], 2850.0)
        self.assertEqual(comparisons[15.0]['discount_difference'], 1900.0)
        self.assertEqual(comparisons[15.0]['projected_balance'], 12150.0)

        # محاكاة على فاتورة واحدة فقط (inv1 بقيمة 10,000 قبل الخصم - 1,000 مرتجع M-101 = وعاء مؤهل 9,000)
        res_scoped = self.client_acc.post(
            '/api/accounting/adjustments/simulate-discount/',
            {
                'customer_id': self.customer.client_id,
                'season_id': self.season_open.client_id,
                'test_percentages': [10],
                'invoice_ids': [self.inv1.client_id],
            },
            format='json',
        )
        self.assertEqual(res_scoped.status_code, 200)
        scoped_comp = res_scoped.json()['comparisons'][0]
        self.assertEqual(scoped_comp['base_subtotal'], 9000.0)
        self.assertEqual(scoped_comp['discount_difference'], 450.0)
        self.assertEqual(scoped_comp['projected_balance'], 13600.0)

        # التحقق الصارم من عدم حدوث أي تعديل على DB
        self.assertEqual(CustomerAdjustment.objects.count(), 0)
        self.customer.refresh_from_db()
        self.inv1.refresh_from_db()
        self.assertEqual(self.customer.discount_percentage, cust_disc_before)
        self.assertEqual(
            (
                self.inv1.subtotal,
                self.inv1.discount_percentage,
                self.inv1.discount_amount,
                self.inv1.total_amount,
            ),
            inv1_before,
        )

    def test_apply_discount_future_only_and_retroactive_credit_note_preserves_invoices(self):
        """
        - `future_only` يحدّث نسبة العميل الافتراضية فقط دون إنشاء إشعار أو لمس الفواتير.
        - `retroactive_credit_note` يصدر إشعار خصم بأثر رجعي رقم 7001 مع بقاء الفواتير القديمة سليمة 100%.
        """
        with enforce_postgresql_for_update_rules():
            # 1) تطبيق على الفواتير الجديدة فقط (5% -> 8%)
            res_future = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'new_discount_percentage': 8,
                    'scope': 'future_only',
                    'notes': 'اتفاق جديد من الشهر القادم',
                },
                format='json',
            )
            self.assertEqual(res_future.status_code, 200, res_future.content)
            self.assertEqual(res_future.json()['scope'], 'future_only')
            self.assertIsNone(res_future.json()['adjustment'])
            self.assertEqual(CustomerAdjustment.objects.count(), 0)
            self.customer.refresh_from_db()
            self.assertEqual(self.customer.discount_percentage, Decimal('8.00'))

            # 2) إصدار إشعار خصم بأثر رجعي على الفاتورتين (لرفع الخصم الفعلي من 5% إلى 12%)
            # إجمالي الفاتورتين 20,000 - مرتجع 1,000 = وعاء مؤهل 19,000، الخصم الفعلي عليه = 950 (5%)
            # الخصم المقترح (12%) = 2,280 -> فرق الخصم = 1,330.00
            inv1_snapshot = (
                self.inv1.invoice_number,
                self.inv1.invoice_date,
                self.inv1.subtotal,
                self.inv1.discount_percentage,
                self.inv1.discount_amount,
                self.inv1.total_amount,
            )
            inv2_snapshot = (
                self.inv2.invoice_number,
                self.inv2.invoice_date,
                self.inv2.subtotal,
                self.inv2.discount_percentage,
                self.inv2.discount_amount,
                self.inv2.total_amount,
            )

            res_retro = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'new_discount_percentage': 12,
                    'scope': 'retroactive_credit_note',
                    'update_customer_default': True,
                    'invoice_ids': [self.inv1.client_id, self.inv2.client_id],
                    'notes': 'تسوية خصم الموسم بأثر رجعي',
                },
                format='json',
            )
            self.assertEqual(res_retro.status_code, 201, res_retro.content)
            payload = res_retro.json()
            adj = payload['adjustment']
            self.assertEqual(adj['adjustment_number'], 7001)
            self.assertEqual(adj['adjustment_type'], CustomerAdjustment.TYPE_RETROACTIVE_DISCOUNT)
            self.assertEqual(adj['amount'], 1330.0)
            self.assertEqual(adj['base_amount'], 19000.0)
            self.assertEqual(adj['old_discount_percentage'], 8.0)
            self.assertEqual(adj['new_discount_percentage'], 12.0)
            self.assertEqual(sorted(adj['related_invoice_numbers']), [1001, 1002])
            self.assertEqual(len(adj['items_breakdown']), 2)

            # التحقق من تحديث نسبة العميل الافتراضية
            self.customer.refresh_from_db()
            self.assertEqual(self.customer.discount_percentage, Decimal('12.00'))

            # التحقق القاطع من بقاء الفواتير القديمة سليمة تماماً دون أي تعديل
            self.inv1.refresh_from_db()
            self.inv2.refresh_from_db()
            self.assertEqual(
                (
                    self.inv1.invoice_number,
                    self.inv1.invoice_date,
                    self.inv1.subtotal,
                    self.inv1.discount_percentage,
                    self.inv1.discount_amount,
                    self.inv1.total_amount,
                ),
                inv1_snapshot,
            )
            self.assertEqual(
                (
                    self.inv2.invoice_number,
                    self.inv2.invoice_date,
                    self.inv2.subtotal,
                    self.inv2.discount_percentage,
                    self.inv2.discount_amount,
                    self.inv2.total_amount,
                ),
                inv2_snapshot,
            )

            # التحقق من انعكاس التسوية على رصيد العميل: 14,050 - 1,330 = 12,720.00
            res_cust = self.client_acc.get(
                f'/api/accounting/customers/{self.customer.client_id}/?season_id={self.season_open.client_id}'
            )
            self.assertEqual(res_cust.status_code, 200)
            self.assertEqual(res_cust.json()['total_adjustments'], 1330.0)
            self.assertEqual(res_cust.json()['current_balance'], 12720.0)

    def test_clearance_break_purchased_models_and_eid_bonus_cross_season_history(self):
        """
        - استعلام الموديلات المشتراة للعميل في الموسم (مع خصم المرتجع لحساب الصافي).
        - تسجيل إشعار كسر موسم بتفاصيل جرد مخزن العميل.
        - تسجيل عيديات عبر أكثر من موسم واستعلام تاريخها عبر `/customer-history/`.
        """
        # 1) استعلام الموديلات المشتراة للعميل في الموسم المفتوح
        res_models = self.client_acc.get(
            f'/api/accounting/adjustments/customer-purchased-models/?customer_id={self.customer.client_id}&season_id={self.season_open.client_id}'
        )
        self.assertEqual(res_models.status_code, 200, res_models.content)
        models_list = {m['model_code']: m for m in res_models.json()['models']}
        self.assertIn('M-101', models_list)
        self.assertIn('M-202', models_list)
        # M-101: اشترى 100 وأرجع 10 -> صافي 90
        self.assertEqual(models_list['M-101']['purchased_pieces'], 100)
        self.assertEqual(models_list['M-101']['returned_pieces'], 10)
        self.assertEqual(models_list['M-101']['net_purchased_pieces'], 90)
        self.assertEqual(models_list['M-101']['unit_price'], 100.0)
        self.assertEqual(models_list['M-101']['original_discount_pct'], 5.0)
        self.assertEqual(models_list['M-101']['invoice_numbers'], [1001])

        # 2) تسجيل كسر موسم بجرد بضاعة العميل (30 قطعة M-101 * 100 * 15% = 450 + 10 قطع M-202 * 200 * 20% = 400 -> 850)
        with enforce_postgresql_for_update_rules():
            res_clear = self.client_acc.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': self.customer.client_id,
                    'adjustment_type': CustomerAdjustment.TYPE_CLEARANCE_BREAK,
                    'adjustment_date': date.today().isoformat(),
                    'related_invoice_ids': [self.inv1.client_id, self.inv2.client_id],
                    'items_breakdown': [
                        {
                            'model_id': self.model_a.client_id,
                            'model_code': 'M-101',
                            'description': 'تيشيرت قطن فاخر',
                            'quantity_pieces': 30,
                            'unit_price': 100,
                            'original_discount_pct': 5,
                            'applied_discount_pct': 15,
                        },
                        {
                            'model_id': self.model_b.client_id,
                            'model_code': 'M-202',
                            'description': 'سويت شيرت شتوي تقيل',
                            'quantity_pieces': 10,
                            'unit_price': 200,
                            'original_discount_pct': 5,
                            'applied_discount_pct': 20,
                        },
                    ],
                    'notes': 'جرد مخزن العميل نهاية الموسم',
                },
                format='json',
            )
            self.assertEqual(res_clear.status_code, 201, res_clear.content)
            clear_data = res_clear.json()
            self.assertEqual(clear_data['adjustment_number'], 7001)
            self.assertEqual(clear_data['adjustment_type'], CustomerAdjustment.TYPE_CLEARANCE_BREAK)
            self.assertEqual(clear_data['amount'], 850.0)
            self.assertEqual(clear_data['base_amount'], 5000.0)
            self.assertEqual(len(clear_data['items_breakdown']), 2)

            # 3) وجود عيدية تاريخية في الموسم القديم المقفل (تُسجل عبر DB لمحاكاة موسم سابق قبل تقفيله)
            CustomerAdjustment.objects.create(
                adjustment_number=7002,
                season=self.season_old,
                customer=self.customer,
                adjustment_type=CustomerAdjustment.TYPE_EID_BONUS,
                adjustment_date=date.today() - timedelta(days=120),
                amount=Decimal('750.00'),
                notes='عيدية عيد الأضحى 2025',
                created_by=self.acc_user,
            )

            # 4) تسجيل عيدية جديدة في الموسم الحالي المفتوح عبر API
            res_eid = self.client_acc.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': self.customer.client_id,
                    'adjustment_type': CustomerAdjustment.TYPE_EID_BONUS,
                    'adjustment_date': date.today().isoformat(),
                    'amount': 1200,
                    'notes': 'عيدية عيد الفطر 2026',
                },
                format='json',
            )
            self.assertEqual(res_eid.status_code, 201, res_eid.content)
            self.assertEqual(res_eid.json()['adjustment_number'], 7003)
            self.assertEqual(res_eid.json()['amount'], 1200.0)

        # 5) استعلام تاريخ التسويات والعيديات عبر جميع المواسم
        res_hist = self.client_acc.get(
            f'/api/accounting/adjustments/customer-history/?customer_id={self.customer.client_id}'
        )
        self.assertEqual(res_hist.status_code, 200, res_hist.content)
        hist = res_hist.json()
        self.assertEqual(hist['totals']['count'], 3)
        self.assertEqual(hist['totals']['total_clearance_break'], 850.0)
        self.assertEqual(hist['totals']['total_eid_bonus'], 1950.0)
        self.assertEqual(hist['totals']['total_all'], 2800.0)
        self.assertEqual(len(hist['seasons']), 2)
        self.assertEqual(len(hist['eid_bonuses_by_season']), 2)
        eid_by_name = {row['season_name']: row['total_amount'] for row in hist['eid_bonuses_by_season']}
        self.assertEqual(eid_by_name['موسم صيف 2025 القديم'], 750.0)
        self.assertEqual(eid_by_name['موسم شتاء 2026 المفتوح'], 1200.0)

    def test_statement_closing_preview_close_and_cancellation_and_closed_season_guard(self):
        """
        التحقق من:
        - انعكاس التسويات على كشف حساب العميل، قائمة العملاء، معاينة تقفيل الموسم، وتقفيل الموسم الفعلي.
        - إلغاء تسوية يعيد الرصيد فوراً (بصلاحية الإلغاء فقط).
        - منع إنشاء أو إلغاء أي تسوية داخل موسم مقفل (400).
        """
        # إنشاء إشعارين في الموسم المفتوح: كسر موسم 1,000 + عيدية 550 = 1,550
        # الرصيد المتوقع = 14,050 - 1,550 = 12,500.00
        res1 = self.client_acc.post(
            '/api/accounting/adjustments/',
            {
                'customer_id': self.customer.client_id,
                'adjustment_type': CustomerAdjustment.TYPE_CLEARANCE_BREAK,
                'amount': 1000,
                'notes': 'كسر موسم',
            },
            format='json',
        )
        self.assertEqual(res1.status_code, 201)
        adj1_id = res1.json()['id']

        res2 = self.client_acc.post(
            '/api/accounting/adjustments/',
            {
                'customer_id': self.customer.client_id,
                'adjustment_type': CustomerAdjustment.TYPE_EID_BONUS,
                'amount': 550,
                'notes': 'عيدية',
            },
            format='json',
        )
        self.assertEqual(res2.status_code, 201)
        adj2_id = res2.json()['id']

        # 1) فحص كشف حساب العميل
        res_stmt = self.client_acc.get(
            f'/api/accounting/customers/{self.customer.client_id}/statement/?season_id={self.season_open.client_id}'
        )
        self.assertEqual(res_stmt.status_code, 200, res_stmt.content)
        stmt = res_stmt.json()
        self.assertEqual(stmt['summary']['total_adjustments'], 1550.0)
        self.assertEqual(stmt['summary']['active_adjustments_count'], 2)
        self.assertEqual(stmt['summary']['current_balance'], 12500.0)
        adj_entries = [e for e in stmt['entries'] if e['entry_type'] == 'adjustment']
        self.assertEqual(len(adj_entries), 2)
        self.assertEqual(stmt['entries'][-1]['running_balance'], 12500.0)

        # 2) فحص إلغاء التسوية بصلاحية غير مخوّلة (403) ثم مخوّلة (200)
        res_cancel_denied = self.client_no_cancel.post(
            f'/api/accounting/adjustments/{adj2_id}/cancel/',
            {'cancel_reason': 'محاولة بدون صلاحية'},
            format='json',
        )
        self.assertEqual(res_cancel_denied.status_code, 403)

        with enforce_postgresql_for_update_rules():
            res_cancel_ok = self.client_acc.post(
                f'/api/accounting/adjustments/{adj2_id}/cancel/',
                {'cancel_reason': 'خطأ إدخال'},
                format='json',
            )
            self.assertEqual(res_cancel_ok.status_code, 200, res_cancel_ok.content)
            self.assertEqual(res_cancel_ok.json()['status'], CustomerAdjustment.STATUS_CANCELLED)

        # الرصيد بعد إلغاء العيدية 550 يرجع لـ 13,050.00 (14,050 - 1,000)
        # 3) فحص معاينة تقفيل الموسم
        res_prev = self.client_acc.get(
            f'/api/accounting/seasons/{self.season_open.client_id}/closing-preview/'
        )
        self.assertEqual(res_prev.status_code, 200, res_prev.content)
        prev = res_prev.json()
        self.assertEqual(prev['summary']['total_adjustments'], 1000.0)
        self.assertEqual(prev['summary']['net_closing_balance'], 13050.0)
        cust_row = [r for r in prev['customers'] if r['customer_id'] == self.customer.client_id][0]
        self.assertEqual(cust_row['total_adjustments'], 1000.0)
        self.assertEqual(cust_row['closing_balance'], 13050.0)

        # 4) منع إنشاء تسوية في موسم مقفل (400)
        res_closed_create = self.client_acc.post(
            '/api/accounting/adjustments/',
            {
                'customer_id': self.customer.client_id,
                'season_id': self.season_old.client_id,
                'adjustment_type': CustomerAdjustment.TYPE_EID_BONUS,
                'amount': 300,
            },
            format='json',
        )
        self.assertEqual(res_closed_create.status_code, 400)

        # 5) تقفيل الموسم المفتوح وترحيل الرصيد (13,050.00) لموسم جديد
        with enforce_postgresql_for_update_rules():
            res_close = self.client_acc.post(
                f'/api/accounting/seasons/{self.season_open.client_id}/close/',
                {
                    'next_season_name': 'موسم صيف 2026 الجديد',
                    'next_season_start_date': date.today().isoformat(),
                },
                format='json',
            )
            self.assertEqual(res_close.status_code, 200, res_close.content)
            next_season_id = res_close.json()['next_season']['id']

        next_season = AccountingSeason.objects.get(client_id=next_season_id)
        carried_ob = CustomerSeasonOpeningBalance.objects.get(
            season=next_season, customer=self.customer
        )
        self.assertEqual(carried_ob.opening_balance, Decimal('13050.00'))

        # 6) منع إلغاء التسوية الأولى بعد تقفيل موسمها (400)
        res_cancel_closed = self.client_acc.post(
            f'/api/accounting/adjustments/{adj1_id}/cancel/',
            {'cancel_reason': 'بعد التقفيل'},
            format='json',
        )
        self.assertEqual(res_cancel_closed.status_code, 400)

        # 7) صلاحية المستخدم المرفوض
        self.assertEqual(self.client_denied.get('/api/accounting/adjustments/').status_code, 403)

    def test_no_double_retroactive_discount_stacking_10_to_15_to_20(self):
        """
        التحقق القاطع من عدم تضاعف الخصم بأثر رجعي على نفس الفاتورة:
        فاتورة بقيمة 10,000 قبل الخصم عليها خصم أصلي 10% (= 1,000):
        1) رفع إلى 15% -> إشعار بـ 500.00 فقط.
        2) محاولة تطبيق 15% مرة أخرى -> المحاكاة ترجع فرق 0 والتطبيق يرفض بـ 400.
        3) رفع لاحقاً إلى 20% -> المحاكاة والتطبيق يحسبان فرق الـ 5% الإضافية فقط (= 500.00 وليس 1,000.00).
        """
        inv10 = Invoice.objects.create(
            invoice_number=1099,
            customer=self.customer,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today(),
            subtotal=Decimal('10000.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('1000.00'),
            total_amount=Decimal('9000.00'),
            total_items_count=1,
            total_pieces_count=100,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )

        with enforce_postgresql_for_update_rules():
            # 1) 10% -> 15% => فرق 500.00
            sim15 = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [15],
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(sim15.status_code, 200, sim15.content)
            self.assertEqual(sim15.json()['scope_summary']['current_discount_amount'], 1000.0)
            self.assertEqual(sim15.json()['comparisons'][0]['discount_difference'], 500.0)

            app15 = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 15,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(app15.status_code, 201, app15.content)
            self.assertEqual(app15.json()['adjustment']['amount'], 500.0)

            # 2) إعادة تطبيق 15% على نفس الفاتورة -> فرق 0 ومرفوض بـ 400
            sim15_again = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [15],
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(sim15_again.status_code, 200)
            self.assertEqual(sim15_again.json()['scope_summary']['current_discount_amount'], 1500.0)
            self.assertEqual(sim15_again.json()['comparisons'][0]['discount_difference'], 0.0)

            app15_again = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 15,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(app15_again.status_code, 400)

            # 3) رفع لاحقاً إلى 20% -> يحسب فرق الـ 5% الإضافية فقط (= 500.00)
            sim20 = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [20],
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(sim20.status_code, 200)
            self.assertEqual(sim20.json()['scope_summary']['current_discount_amount'], 1500.0)
            self.assertEqual(sim20.json()['comparisons'][0]['proposed_discount_amount'], 2000.0)
            self.assertEqual(sim20.json()['comparisons'][0]['discount_difference'], 500.0)

            app20 = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 20,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv10.client_id],
                },
                format='json',
            )
            self.assertEqual(app20.status_code, 201, app20.content)
            self.assertEqual(app20.json()['adjustment']['amount'], 500.0)

    def test_server_side_items_breakdown_recalculation_and_invoice_cancel_guard(self):
        """
        التحقق من:
        - إعادة حساب items_breakdown و amount بالكامل على السيرفر ورفض التلاعب بالمبلغ أو النسبة.
        - منع إلغاء فاتورة مبيعات مرتبطة بإشعار خصم فعّال حتى يتم إلغاء الإشعار أولاً.
        """
        # 1) تلاعب في line_discount_amount + مبلغ amount مخالف -> 400
        tampered_amt = self.client_acc.post(
            '/api/accounting/adjustments/',
            {
                'customer_id': self.customer.client_id,
                'adjustment_type': CustomerAdjustment.TYPE_CLEARANCE_BREAK,
                'amount': 99999,
                'items_breakdown': [
                    {
                        'model_code': 'M-101',
                        'quantity_pieces': 10,
                        'unit_price': 100,
                        'applied_discount_pct': 15,
                        'line_discount_amount': 99999,
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(tampered_amt.status_code, 400)

        # 2) نسبة خصم > 100% في items_breakdown -> 400
        over_pct = self.client_acc.post(
            '/api/accounting/adjustments/',
            {
                'customer_id': self.customer.client_id,
                'adjustment_type': CustomerAdjustment.TYPE_CLEARANCE_BREAK,
                'items_breakdown': [
                    {
                        'model_code': 'M-101',
                        'quantity_pieces': 10,
                        'unit_price': 100,
                        'applied_discount_pct': 120,
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(over_pct.status_code, 400)

        # 3) إرسال line_discount_amount مزيف بدون amount -> السيرفر يتجاهله ويحسب القيمة الصحيحة (10 * 100 * 15% = 150)
        with enforce_postgresql_for_update_rules():
            recalc = self.client_acc.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': self.customer.client_id,
                    'adjustment_type': CustomerAdjustment.TYPE_CLEARANCE_BREAK,
                    'related_invoice_ids': [self.inv1.client_id],
                    'items_breakdown': [
                        {
                            'model_code': 'M-101',
                            'quantity_pieces': 10,
                            'unit_price': 100,
                            'applied_discount_pct': 15,
                            'line_discount_amount': 8888,
                        }
                    ],
                },
                format='json',
            )
            self.assertEqual(recalc.status_code, 201, recalc.content)
            self.assertEqual(recalc.json()['amount'], 150.0)
            self.assertEqual(recalc.json()['base_amount'], 1000.0)
            self.assertEqual(recalc.json()['items_breakdown'][0]['line_discount_amount'], 150.0)
            linked_adj_id = recalc.json()['id']

            # 4) محاولة تجاوز مبلغ apply-discount بمبلغ يدوي مخالف -> 400
            tampered_apply = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'new_discount_percentage': 12,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [self.inv2.client_id],
                    'amount': 9999,
                },
                format='json',
            )
            self.assertEqual(tampered_apply.status_code, 400)

            # 5) منع إلغاء الفاتورة inv1 لوجود إشعار خصم فعّال مرتبط بها -> 400
            blocked_inv_cancel = self.client_acc.post(
                f'/api/accounting/invoices/{self.inv1.client_id}/cancel/',
                {'cancel_reason': 'محاولة إلغاء'},
                format='json',
            )
            self.assertEqual(blocked_inv_cancel.status_code, 400)
            self.assertIn('إشعار خصم فعّال', blocked_inv_cancel.json()['detail'])

            # بعد إلغاء إشعار الخصم: تظل inv1 محمية بسبب وجود مرتجع فعّال ret1 يعتمد على كمياتها -> 400
            self.assertEqual(
                self.client_acc.post(
                    f'/api/accounting/adjustments/{linked_adj_id}/cancel/',
                    {'cancel_reason': 'إلغاء الإشعار أولاً'},
                    format='json',
                ).status_code,
                200,
            )
            blocked_by_ret = self.client_acc.post(
                f'/api/accounting/invoices/{self.inv1.client_id}/cancel/',
                {'cancel_reason': 'محاولة إلغاء قبل إلغاء المرتجع'},
                format='json',
            )
            self.assertEqual(blocked_by_ret.status_code, 400)
            self.assertIn('فواتير مرتجع فعّالة', blocked_by_ret.json()['detail'])

            # بعد إلغاء المرتجع ret1 يُسمح بإلغاء inv1 بنجاح -> 200
            self.ret1.status = SalesReturnInvoice.STATUS_CANCELLED
            self.ret1.save(update_fields=['status'])
            self.assertEqual(
                self.client_acc.post(
                    f'/api/accounting/invoices/{self.inv1.client_id}/cancel/',
                    {'cancel_reason': 'إلغاء الفاتورة بعد إلغاء الإشعار والمرتجع'},
                    format='json',
                ).status_code,
                200,
            )

    def test_invoice_only_user_blocked_from_customer_balances_and_apply_discount(self):
        """موظف الفواتير فقط يُمنع من قوائم أرصدة العملاء وجميع نقاط الخصومات والتسويات وقائمة عملاء الشيكات."""
        inv_only_role = Role.objects.create(
            name='موظف فواتير فقط تسويات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': True,
                'accounting_cancel_invoice': False,
            },
        )
        inv_only_user = UserProfile.objects.create(
            username='adj_inv_only',
            real_name='موظف فواتير',
            role=inv_only_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        client_inv_only = APIClient()
        client_inv_only.credentials(HTTP_AUTHORIZATION=f'Bearer {inv_only_user.auth_token}')

        self.assertEqual(client_inv_only.get('/api/accounting/payments/customers/').status_code, 403)
        self.assertEqual(client_inv_only.get('/api/accounting/cheques/customers/').status_code, 403)
        self.assertEqual(client_inv_only.get('/api/accounting/adjustments/').status_code, 403)
        self.assertEqual(client_inv_only.get('/api/accounting/adjustments/customers/').status_code, 403)
        self.assertEqual(
            client_inv_only.get(
                f'/api/accounting/adjustments/customer-history/?customer_id={self.customer.client_id}'
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.get(
                f'/api/accounting/adjustments/customer-purchased-models/?customer_id={self.customer.client_id}'
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(
                '/api/accounting/adjustments/simulate-discount/',
                {'customer_id': self.customer.client_id, 'test_percentages': [10]},
                format='json',
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': self.customer.client_id,
                    'adjustment_type': 'eid_bonus',
                    'amount': 100,
                },
                format='json',
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'new_discount_percentage': 10,
                    'scope': 'future_only',
                },
                format='json',
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': self.customer.client_id,
                    'new_discount_percentage': 12,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [self.inv1.client_id],
                },
                format='json',
            ).status_code,
            403,
        )

    def test_retroactive_discount_multistep_heterogeneous_invoices_weights(self):
        """
        توزيع الأوزان التناسبية متعدد الخطوات لفواتير غير متجانسة النسب:
        - فاتورة A (10%)، فاتورة B (15%)، فاتورة C (10%) — كل منها بقيمة 1,000.
        - إشعار 1 لرفع الكل إلى 15%: يشمل A و C فقط (50 + 50 = 100)، ويتجاهل B (فرق 0).
        - إشعار 2 لرفع الكل إلى 20%: يشمل A و B و C معاً (50 + 50 + 50 = 150).
        - عند محاكاة 25% لكل فاتورة على حدة: يكون الخصم الرجعي السابق دقيقاً 100%
          (A=100, B=50, C=100) وفرق 25% = 50 لكل فاتورة بدون أي انحراف.
        - وعند تطبيق 15% على فاتورة 10% مع فاتورة 20%: تُتجاهل الفاتورة الأعلى (لا طرح سالب).
        """
        cust = Customer.objects.create(
            name='عميل فواتير غير متجانسة',
            discount_percentage=Decimal('10.00'),
            is_active=True,
            created_by=self.acc_user,
        )
        inv_a = Invoice.objects.create(
            invoice_number=1201,
            customer=cust,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=5),
            subtotal=Decimal('1000.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('100.00'),
            total_amount=Decimal('900.00'),
            total_items_count=1,
            total_pieces_count=10,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        inv_b = Invoice.objects.create(
            invoice_number=1202,
            customer=cust,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=4),
            subtotal=Decimal('1000.00'),
            discount_percentage=Decimal('15.00'),
            discount_amount=Decimal('150.00'),
            total_amount=Decimal('850.00'),
            total_items_count=1,
            total_pieces_count=10,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        inv_c = Invoice.objects.create(
            invoice_number=1203,
            customer=cust,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=3),
            subtotal=Decimal('1000.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('100.00'),
            total_amount=Decimal('900.00'),
            total_items_count=1,
            total_pieces_count=10,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )

        with enforce_postgresql_for_update_rules():
            # خطوة 1: تطبيق 15% على الثلاث فواتير -> يُنشئ 100.00 (A=50, C=50) ويتجاهل B
            app1 = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 15,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv_a.client_id, inv_b.client_id, inv_c.client_id],
                },
                format='json',
            )
            self.assertEqual(app1.status_code, 201, app1.content)
            self.assertEqual(app1.json()['adjustment']['amount'], 100.0)
            self.assertEqual(sorted(app1.json()['adjustment']['related_invoice_numbers']), [1201, 1203])

            # خطوة 2: تطبيق 20% على الثلاث فواتير -> 50 + 50 + 50 = 150.00
            app2 = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 20,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv_a.client_id, inv_b.client_id, inv_c.client_id],
                },
                format='json',
            )
            self.assertEqual(app2.status_code, 201, app2.content)
            self.assertEqual(app2.json()['adjustment']['amount'], 150.0)
            adj2_id = app2.json()['adjustment']['id']

            # خطوة 3: محاكاة 25% لكل فاتورة على حدة — التحقق من عدم انحراف الأوزان التناسبية
            sim_b = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [25],
                    'invoice_ids': [inv_b.client_id],
                },
                format='json',
            )
            self.assertEqual(sim_b.status_code, 200, sim_b.content)
            self.assertEqual(sim_b.json()['comparisons'][0]['prior_retroactive_discount'], 50.0)
            self.assertEqual(sim_b.json()['comparisons'][0]['discount_difference'], 50.0)

            sim_a = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [25],
                    'invoice_ids': [inv_a.client_id],
                },
                format='json',
            )
            self.assertEqual(sim_a.status_code, 200, sim_a.content)
            self.assertEqual(sim_a.json()['comparisons'][0]['prior_retroactive_discount'], 100.0)
            self.assertEqual(sim_a.json()['comparisons'][0]['discount_difference'], 50.0)

            # خطوة 4: إلغاء الإشعار الثاني ثم إعادة محاكاة 20% -> ترجع 150.00 بالضبط
            self.assertEqual(
                self.client_acc.post(
                    f'/api/accounting/adjustments/{adj2_id}/cancel/',
                    {'cancel_reason': 'تراجع'},
                    format='json',
                ).status_code,
                200,
            )
            sim20_after_cancel = self.client_acc.post(
                '/api/accounting/adjustments/simulate-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'test_percentages': [20],
                    'invoice_ids': [inv_a.client_id, inv_b.client_id, inv_c.client_id],
                },
                format='json',
            )
            self.assertEqual(sim20_after_cancel.status_code, 200)
            self.assertEqual(sim20_after_cancel.json()['comparisons'][0]['discount_difference'], 150.0)

            # خطوة 5: إضافة فاتورة بنسبة أعلى (20%) ومحاولة تطبيق 15% مع فاتورة 10% -> تُتجاهل فاتورة الـ 20% دون طرح سالب
            inv_high = Invoice.objects.create(
                invoice_number=1204,
                customer=cust,
                season=self.season_open,
                factory=self.factory,
                invoice_date=date.today(),
                subtotal=Decimal('1000.00'),
                discount_percentage=Decimal('20.00'),
                discount_amount=Decimal('200.00'),
                total_amount=Decimal('800.00'),
                total_items_count=1,
                total_pieces_count=10,
                status=Invoice.STATUS_ACTIVE,
                created_by=self.acc_user,
            )
            inv_low = Invoice.objects.create(
                invoice_number=1205,
                customer=cust,
                season=self.season_open,
                factory=self.factory,
                invoice_date=date.today(),
                subtotal=Decimal('1000.00'),
                discount_percentage=Decimal('10.00'),
                discount_amount=Decimal('100.00'),
                total_amount=Decimal('900.00'),
                total_items_count=1,
                total_pieces_count=10,
                status=Invoice.STATUS_ACTIVE,
                created_by=self.acc_user,
            )
            app_mixed = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 15,
                    'scope': 'retroactive_credit_note',
                    'invoice_ids': [inv_high.client_id, inv_low.client_id],
                },
                format='json',
            )
            self.assertEqual(app_mixed.status_code, 201, app_mixed.content)
            self.assertEqual(app_mixed.json()['adjustment']['amount'], 50.0)
            self.assertEqual(app_mixed.json()['adjustment']['related_invoice_numbers'], [1205])

    def test_retroactive_discount_excludes_returns_and_breakdown_rounding_tolerance(self):
        """
        - استبعاد المرتجعات الفعّالة بالكامل من وعاء الخصم بأثر رجعي (simulate + apply).
        - قبول فارق تقريب طفيف حتى 0.05 مع اعتماد قيمة السيرفر الدقيقة ورفض الفارق الأكبر (> 0.05).
        """
        cust = Customer.objects.create(
            name='عميل مرتجعات وأثر رجعي',
            discount_percentage=Decimal('10.00'),
            is_active=True,
            created_by=self.acc_user,
        )
        inv = Invoice.objects.create(
            invoice_number=1301,
            customer=cust,
            season=self.season_open,
            factory=self.factory,
            invoice_date=date.today() - timedelta(days=5),
            subtotal=Decimal('10000.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('1000.00'),
            total_amount=Decimal('9000.00'),
            total_items_count=1,
            total_pieces_count=100,
            status=Invoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        InvoiceItem.objects.create(
            invoice=inv,
            line_number=1,
            model_item=self.model_a,
            model_code='M-101',
            description='تيشيرت قطن فاخر',
            quantity_pieces=100,
            unit_price=Decimal('100.00'),
            line_total=Decimal('10000.00'),
        )
        ret = SalesReturnInvoice.objects.create(
            return_number=2301,
            customer=cust,
            season=self.season_open,
            factory=self.factory,
            return_date=date.today() - timedelta(days=2),
            subtotal=Decimal('6000.00'),
            discount_percentage=Decimal('10.00'),
            discount_amount=Decimal('600.00'),
            total_amount=Decimal('5400.00'),
            total_items_count=1,
            total_pieces_count=60,
            status=SalesReturnInvoice.STATUS_ACTIVE,
            created_by=self.acc_user,
        )
        SalesReturnItem.objects.create(
            sales_return=ret,
            line_number=1,
            model_item=self.model_a,
            model_code='M-101',
            description='تيشيرت قطن فاخر',
            quantity_pieces=60,
            unit_price=Decimal('100.00'),
            line_total=Decimal('6000.00'),
        )

        # صافي البضاعة المحتفظ بها = 40 قطعة × 100 = 4,000 -> رصيد حالي 3,600
        # رفع الخصم بأثر رجعي من 10% إلى 20% = 400.00 فقط (وليس 1,000!)
        sim = self.client_acc.post(
            '/api/accounting/adjustments/simulate-discount/',
            {
                'customer_id': cust.client_id,
                'season_id': self.season_open.client_id,
                'test_percentages': [20],
            },
            format='json',
        )
        self.assertEqual(sim.status_code, 200, sim.content)
        sim_body = sim.json()
        self.assertEqual(sim_body['total_returns_subtotal'], 6000.0)
        self.assertEqual(sim_body['net_eligible_subtotal'], 4000.0)
        self.assertEqual(sim_body['comparisons'][0]['discount_difference'], 400.0)
        self.assertEqual(sim_body['comparisons'][0]['projected_balance'], 3200.0)

        with enforce_postgresql_for_update_rules():
            app = self.client_acc.post(
                '/api/accounting/adjustments/apply-discount/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'new_discount_percentage': 20,
                    'scope': 'retroactive_credit_note',
                },
                format='json',
            )
            self.assertEqual(app.status_code, 201, app.content)
            adj = app.json()['adjustment']
            self.assertEqual(adj['amount'], 400.0)
            self.assertEqual(adj['base_amount'], 4000.0)
            self.assertEqual(adj['items_breakdown'][0]['quantity_pieces'], 40)

            # قبول فارق تقريب 0.02 واعتماد قيمة السيرفر الدقيقة (2.18 + 2.39 = 4.57)
            ok_tol = self.client_acc.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'adjustment_type': 'clearance_break',
                    'amount': 4.55,
                    'items_breakdown': [
                        {
                            'model_code': 'M-101',
                            'quantity_pieces': 1,
                            'unit_price': 14.50,
                            'applied_discount_pct': 15,
                        },
                        {
                            'model_code': 'M-202',
                            'quantity_pieces': 1,
                            'unit_price': 15.90,
                            'applied_discount_pct': 15,
                        },
                    ],
                },
                format='json',
            )
            self.assertEqual(ok_tol.status_code, 201, ok_tol.content)
            self.assertEqual(ok_tol.json()['amount'], 4.57)

            # رفض فارق متعمد > 0.05 بـ 400
            bad_tol = self.client_acc.post(
                '/api/accounting/adjustments/',
                {
                    'customer_id': cust.client_id,
                    'season_id': self.season_open.client_id,
                    'adjustment_type': 'clearance_break',
                    'amount': 4.40,
                    'items_breakdown': [
                        {
                            'model_code': 'M-101',
                            'quantity_pieces': 1,
                            'unit_price': 14.50,
                            'applied_discount_pct': 15,
                        },
                        {
                            'model_code': 'M-202',
                            'quantity_pieces': 1,
                            'unit_price': 15.90,
                            'applied_discount_pct': 15,
                        },
                    ],
                },
                format='json',
            )
            self.assertEqual(bad_tol.status_code, 400)
