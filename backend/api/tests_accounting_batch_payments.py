"""
اختبارات شاملة لقسم الحسابات — المرحلة 3 من 4 (الدفعات والتحصيلات الجماعية وكشوف التحصيل):
- ترحيل كشف تحصيل جماعي كبير (30 دفعة لعملاء مختلفين بطرق دفع متنوعة) دفعة واحدة
  مع التحقق الدقيق من أرصدة العملاء والترقيم التسلسلي (batch 1001+, payments 5001+)
  وتفصيل الإجماليات حسب طريقة الدفع.
- الربط الذكي بمحفظة الشيكات: إنشاء سجل CustomerCheque مرتبط بـ linked_payment تلقائياً
  داخل نفس الـ transaction وظهوره الفوري في /api/accounting/cheques/ بدون أي خصم مزدوج.
- التراجع الذري الكامل (Atomic Rollback) عند وجود أي سطر غير صالح في الكشف
  (مبلغ <= 0، عميل غير موجود، طريقة دفع غير صالحة، بيانات شيك ناقصة).
- منع الترحيل الجماعي داخل موسم مقفل (400).
- فلاتر القراءة (?season_id=, ?customer_id=, ?payment_method=, ?date_from=, ?date_to=, ?search=)
  لكل من /api/accounting/payments/ و /api/accounting/payments/batches/.
- التحقق من الصلاحيات وقواعد select_for_update الصارمة لـ PostgreSQL.
"""
from datetime import date, timedelta
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AccountingSeason,
    Customer,
    CustomerCheque,
    CustomerPayment,
    CustomerSeasonOpeningBalance,
    PaymentCollectionBatch,
    Role,
    UserProfile,
)
from .tests_phase1_2_production_auth_and_pg_safety import (
    enforce_postgresql_for_update_rules,
)


class AccountingBatchPaymentsTests(TestCase):
    def setUp(self):
        self.acc_role = Role.objects.create(
            name='محاسب تحصيلات',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.acc_user = UserProfile.objects.create(
            username='batch_acc',
            real_name='سامح المحاسب',
            role=self.acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.inv_only_role = Role.objects.create(
            name='فواتير وحسابات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': True,
                'accounting_cancel_invoice': False,
            },
        )
        self.inv_only_user = UserProfile.objects.create(
            username='batch_inv_only',
            real_name='كريم فواتير',
            role=self.inv_only_role,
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
            username='batch_denied',
            real_name='مستخدم عادي',
            role=self.denied_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.client_acc = APIClient()
        self.client_acc.credentials(HTTP_AUTHORIZATION=f'Bearer {self.acc_user.auth_token}')

        self.client_inv_only = APIClient()
        self.client_inv_only.credentials(
            HTTP_AUTHORIZATION=f'Bearer {self.inv_only_user.auth_token}'
        )

        self.client_denied = APIClient()
        self.client_denied.credentials(
            HTTP_AUTHORIZATION=f'Bearer {self.denied_user.auth_token}'
        )

        self.season_open = AccountingSeason.objects.create(
            name='موسم شتاء 2026 المفتوح',
            start_date=date.today() - timedelta(days=30),
            status=AccountingSeason.STATUS_OPEN,
            is_current=True,
            created_by=self.acc_user,
        )
        self.season_closed = AccountingSeason.objects.create(
            name='موسم صيف 2025 المقفل',
            start_date=date.today() - timedelta(days=180),
            end_date=date.today() - timedelta(days=40),
            status=AccountingSeason.STATUS_CLOSED,
            is_current=False,
            created_by=self.acc_user,
        )

        # إنشاء 10 عملاء بأرصدة أول مدة معروفة بدقة 10,000.00 لكل عميل
        self.customers = []
        for idx in range(1, 11):
            cust = Customer.objects.create(
                name=f'عميل التحصيل رقم {idx}',
                phone=f'010000000{idx:02d}',
                discount_percentage=Decimal('0.00'),
                created_by=self.acc_user,
            )
            CustomerSeasonOpeningBalance.objects.create(
                season=self.season_open,
                customer=cust,
                opening_balance=Decimal('10000.00'),
            )
            self.customers.append(cust)

    def test_large_batch_30_payments_balances_and_filters(self):
        """ترحيل كشف جماعي بـ 30 دفعة لـ 10 عملاء والتحقق من الأرصدة والفلاتر والتسلسل."""
        methods_cycle = ['cash', 'bank_transfer', 'other']
        entries = []
        expected_paid_by_cust = {c.client_id: Decimal('0.00') for c in self.customers}
        expected_method_totals = {
            'cash': Decimal('0.00'),
            'bank_transfer': Decimal('0.00'),
            'cheque': Decimal('0.00'),
            'other': Decimal('0.00'),
        }

        collection_date_str = '2026-12-20'
        for i in range(30):
            cust = self.customers[i % len(self.customers)]
            method = methods_cycle[i % len(methods_cycle)]
            amt = Decimal('100.00') + Decimal(str(i * 10)) + Decimal('0.50')
            entries.append({
                'customer_id': cust.client_id,
                'amount': str(amt),
                'payment_method': method,
                'reference_number': f'REF-{i + 1:03d}' if method != 'cash' else '',
                'notes': f'سطر تحصيل {i + 1}',
            })
            expected_paid_by_cust[cust.client_id] += amt
            expected_method_totals[method] += amt

        expected_grand_total = sum(expected_method_totals.values(), Decimal('0.00'))

        with enforce_postgresql_for_update_rules():
            res = self.client_acc.post(
                '/api/accounting/payments/batch/',
                {
                    'collection_date': collection_date_str,
                    'collector_name': 'أحمد المحصّل — خط قبلي',
                    'notes': 'كشف تحصيل يوم الأحد',
                    'season_id': self.season_open.client_id,
                    'entries': entries,
                },
                format='json',
            )

        self.assertEqual(res.status_code, 201, res.data)
        data = res.data
        self.assertEqual(data['batch_number'], 1001)
        self.assertEqual(data['total_count'], 30)
        self.assertEqual(Decimal(str(data['total_amount'])).quantize(Decimal('0.01')), expected_grand_total)
        self.assertEqual(data['collector_name'], 'أحمد المحصّل — خط قبلي')
        self.assertEqual(len(data['payments']), 30)

        # التحقق من الترقيم التسلسلي المتتالي للدفعات (5001 .. 5030)
        pay_numbers = [p['payment_number'] for p in data['payments']]
        self.assertEqual(pay_numbers, list(range(5001, 5031)))

        # التحقق من تفصيل طرق الدفع
        for m_key, expected_val in expected_method_totals.items():
            self.assertEqual(
                Decimal(str(data['method_totals'][m_key])).quantize(Decimal('0.01')),
                expected_val,
            )

        # التحقق من تحديث أرصدة جميع العملاء بدقة
        cust_res = self.client_acc.get(
            f'/api/accounting/payments/customers/?season_id={self.season_open.client_id}'
        )
        self.assertEqual(cust_res.status_code, 200)
        bal_map = {c['id']: Decimal(str(c['current_balance'])).quantize(Decimal('0.01')) for c in cust_res.data}
        for cust in self.customers:
            expected_bal = Decimal('10000.00') - expected_paid_by_cust[cust.client_id]
            self.assertEqual(bal_map[cust.client_id], expected_bal)

        # التحقق من فلاتر GET /api/accounting/payments/
        c1 = self.customers[0]
        by_cust = self.client_acc.get(
            f'/api/accounting/payments/?season_id={self.season_open.client_id}&customer_id={c1.client_id}'
        )
        self.assertEqual(by_cust.status_code, 200)
        self.assertEqual(len(by_cust.data), 3)

        by_method = self.client_acc.get(
            f'/api/accounting/payments/?season_id={self.season_open.client_id}&payment_method=bank_transfer'
        )
        self.assertEqual(by_method.status_code, 200)
        self.assertEqual(len(by_method.data), 10)

        by_date_in = self.client_acc.get(
            f'/api/accounting/payments/?season_id={self.season_open.client_id}&date_from=2026-12-20&date_to=2026-12-20'
        )
        self.assertEqual(by_date_in.status_code, 200)
        self.assertEqual(len(by_date_in.data), 30)

        by_date_out = self.client_acc.get(
            f'/api/accounting/payments/?season_id={self.season_open.client_id}&date_from=2026-12-21'
        )
        self.assertEqual(by_date_out.status_code, 200)
        self.assertEqual(len(by_date_out.data), 0)

        by_search = self.client_acc.get(
            f'/api/accounting/payments/?season_id={self.season_open.client_id}&search=REF-002'
        )
        self.assertEqual(by_search.status_code, 200)
        self.assertEqual(len(by_search.data), 1)
        self.assertEqual(by_search.data[0]['reference_number'], 'REF-002')

        # التحقق من GET /api/accounting/payments/batches/
        batches_res = self.client_acc.get(
            f'/api/accounting/payments/batches/?season_id={self.season_open.client_id}&search=خط قبلي'
        )
        self.assertEqual(batches_res.status_code, 200)
        self.assertEqual(len(batches_res.data), 1)
        self.assertEqual(batches_res.data[0]['batch_number'], 1001)
        self.assertEqual(len(batches_res.data[0]['payments']), 30)

    def test_batch_cheque_auto_links_wallet_without_double_deduction(self):
        """سطر الدفع بالشيك ينشئ CustomerCheque مرتبط بـ linked_payment بدون خصم مزدوج."""
        c1 = self.customers[0]
        c2 = self.customers[1]
        due_str = (date.today() + timedelta(days=15)).isoformat()

        with enforce_postgresql_for_update_rules():
            res = self.client_acc.post(
                '/api/accounting/payments/batch/',
                {
                    'collection_date': date.today().isoformat(),
                    'collector_name': 'محمود المحصّل',
                    'entries': [
                        {
                            'customer_id': c1.client_id,
                            'amount': '1500.00',
                            'payment_method': 'cash',
                            'notes': 'نقدي',
                        },
                        {
                            'customer_id': c1.client_id,
                            'amount': '2500.00',
                            'payment_method': 'cheque',
                            'drawer_name': 'شركة النور للتجارة',
                            'cheque_number': 'CHQ-778899',
                            'bank_name': 'البنك الأهلي المصري',
                            'due_date': due_str,
                            'notes': 'شيك استحقاق منتصف الشهر',
                        },
                        {
                            'customer_id': c2.client_id,
                            'amount': '3000.00',
                            'payment_method': 'bank_transfer',
                            'reference_number': 'TRF-5544',
                        },
                    ],
                },
                format='json',
            )

        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data['total_count'], 3)
        self.assertEqual(Decimal(str(res.data['total_amount'])), Decimal('7000.0'))
        self.assertEqual(Decimal(str(res.data['method_totals']['cash'])), Decimal('1500.0'))
        self.assertEqual(Decimal(str(res.data['method_totals']['cheque'])), Decimal('2500.0'))
        self.assertEqual(Decimal(str(res.data['method_totals']['bank_transfer'])), Decimal('3000.0'))

        # التحقق من إنشاء شيك واحد بالضبط في محفظة الشيكات مرتبط بالدفعة
        cheques = list(CustomerCheque.objects.all())
        self.assertEqual(len(cheques), 1)
        chq = cheques[0]
        self.assertEqual(chq.drawer_name, 'شركة النور للتجارة')
        self.assertEqual(chq.cheque_number, 'CHQ-778899')
        self.assertEqual(chq.bank_name, 'البنك الأهلي المصري')
        self.assertEqual(chq.amount, Decimal('2500.00'))
        self.assertEqual(chq.status, CustomerCheque.STATUS_IN_PORTFOLIO)
        self.assertEqual(chq.received_from_customer_id, c1.pk)
        self.assertIsNotNone(chq.linked_payment_id)
        self.assertEqual(chq.linked_payment.collection_batch.batch_number, 1001)

        # ظهوره الفوري في نقطة نهاية محفظة الشيكات
        wallet_res = self.client_acc.get(
            f'/api/accounting/cheques/?season_id={self.season_open.client_id}'
        )
        self.assertEqual(wallet_res.status_code, 200)
        self.assertEqual(len(wallet_res.data), 1)
        self.assertEqual(wallet_res.data[0]['cheque_number'], 'CHQ-778899')

        # التحقق الصارم من عدم وجود أي خصم مزدوج على العميل c1:
        # رصيد أول المدة 10,000 - (1,500 نقدي + 2,500 شيك) = 6,000.00 بالضبط
        cust_res = self.client_acc.get(
            f'/api/accounting/customers/?season_id={self.season_open.client_id}'
        )
        self.assertEqual(cust_res.status_code, 200)
        c1_row = next(r for r in cust_res.data if r['id'] == c1.client_id)
        c2_row = next(r for r in cust_res.data if r['id'] == c2.client_id)
        self.assertEqual(Decimal(str(c1_row['current_balance'])), Decimal('6000.0'))
        self.assertEqual(Decimal(str(c1_row['total_payments'])), Decimal('4000.0'))
        self.assertEqual(Decimal(str(c2_row['current_balance'])), Decimal('7000.0'))

    def test_atomic_rollback_on_any_invalid_row(self):
        """أي خطأ في أي سطر داخل الكشف يتسبب في تراجع ذري كامل (Zero Partial Writes)."""
        c1 = self.customers[0]
        c2 = self.customers[1]
        due_str = (date.today() + timedelta(days=10)).isoformat()

        # حالة 1: السطر الأول والثاني (شيك) صحيحان، والسطر الثالث مبلغه سالب
        with enforce_postgresql_for_update_rules():
            bad_amount_res = self.client_acc.post(
                '/api/accounting/payments/batch/',
                {
                    'collection_date': date.today().isoformat(),
                    'collector_name': 'محصّل اختبار التراجع',
                    'entries': [
                        {
                            'customer_id': c1.client_id,
                            'amount': '500.00',
                            'payment_method': 'cash',
                        },
                        {
                            'customer_id': c2.client_id,
                            'amount': '1200.00',
                            'payment_method': 'cheque',
                            'drawer_name': 'ساحب اختبار',
                            'cheque_number': 'CHQ-ROLLBACK-1',
                            'due_date': due_str,
                        },
                        {
                            'customer_id': c1.client_id,
                            'amount': '-250.00',
                            'payment_method': 'cash',
                        },
                    ],
                },
                format='json',
            )
        self.assertEqual(bad_amount_res.status_code, 400)
        self.assertEqual(bad_amount_res.data.get('row_index'), 2)
        self.assertEqual(PaymentCollectionBatch.objects.count(), 0)
        self.assertEqual(CustomerPayment.objects.count(), 0)
        self.assertEqual(CustomerCheque.objects.count(), 0)

        # حالة 2: عميل غير موجود في السطر الثاني
        bad_cust_res = self.client_acc.post(
            '/api/accounting/payments/batch/',
            {
                'entries': [
                    {
                        'customer_id': c1.client_id,
                        'amount': '400.00',
                        'payment_method': 'cash',
                    },
                    {
                        'customer_id': 'cust-non-existent-9999',
                        'amount': '300.00',
                        'payment_method': 'cash',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(bad_cust_res.status_code, 400)
        self.assertEqual(PaymentCollectionBatch.objects.count(), 0)
        self.assertEqual(CustomerPayment.objects.count(), 0)

        # حالة 3: شيك ببيانات ناقصة (اسم ساحب بدون تاريخ استحقاق)
        bad_cheque_res = self.client_acc.post(
            '/api/accounting/payments/batch/',
            {
                'entries': [
                    {
                        'customer_id': c1.client_id,
                        'amount': '800.00',
                        'payment_method': 'cash',
                    },
                    {
                        'customer_id': c2.client_id,
                        'amount': '900.00',
                        'payment_method': 'cheque',
                        'drawer_name': 'ساحب بدون تاريخ استحقاق',
                        'cheque_number': 'CHQ-NO-DUE',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(bad_cheque_res.status_code, 400)
        self.assertEqual(bad_cheque_res.data.get('row_index'), 1)
        self.assertEqual(PaymentCollectionBatch.objects.count(), 0)
        self.assertEqual(CustomerPayment.objects.count(), 0)
        self.assertEqual(CustomerCheque.objects.count(), 0)

        # التأكد من أن أرصدة العملاء لم تتغير نهائياً
        cust_res = self.client_acc.get(
            f'/api/accounting/payments/customers/?season_id={self.season_open.client_id}'
        )
        for row in cust_res.data:
            self.assertEqual(Decimal(str(row['current_balance'])), Decimal('10000.0'))

    def test_closed_season_blocks_batch_payments_and_permissions(self):
        """منع الترحيل الجماعي داخل موسم مقفل (400) وفحص صلاحيات الوصول."""
        c1 = self.customers[0]

        # 1. موسم مقفل -> 400
        with enforce_postgresql_for_update_rules():
            closed_res = self.client_acc.post(
                '/api/accounting/payments/batch/',
                {
                    'season_id': self.season_closed.client_id,
                    'entries': [
                        {
                            'customer_id': c1.client_id,
                            'amount': '500.00',
                            'payment_method': 'cash',
                        }
                    ],
                },
                format='json',
            )
        self.assertEqual(closed_res.status_code, 400)
        self.assertIn('مُقفل', closed_res.data.get('detail', ''))
        self.assertEqual(PaymentCollectionBatch.objects.count(), 0)
        self.assertEqual(CustomerPayment.objects.count(), 0)

        # 2. مستخدم بدون صلاحية الحسابات -> 403
        self.assertEqual(
            self.client_denied.post(
                '/api/accounting/payments/batch/',
                {
                    'entries': [
                        {
                            'customer_id': c1.client_id,
                            'amount': '500.00',
                            'payment_method': 'cash',
                        }
                    ],
                },
                format='json',
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client_denied.get('/api/accounting/payments/batches/').status_code,
            403,
        )

        # 3. مستخدم يملك صلاحية حسابات (accounting_invoices فقط) يُسمح له بالترحيل الجماعي والاستعلام
        ok_res = self.client_inv_only.post(
            '/api/accounting/payments/batch/',
            {
                'entries': [
                    {
                        'customer_id': c1.client_id,
                        'amount': '250.00',
                        'payment_method': 'cash',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(ok_res.status_code, 201, ok_res.data)
        self.assertEqual(ok_res.data['batch_number'], 1001)

        # ولكن إلغاء الدفعة يبقى محمياً بصلاحية accounting_cancel_invoice
        pay_id = ok_res.data['payments'][0]['id']
        self.assertEqual(
            self.client_inv_only.post(
                f'/api/accounting/payments/{pay_id}/cancel/',
                {'cancel_reason': 'تجربة'},
                format='json',
            ).status_code,
            403,
        )
