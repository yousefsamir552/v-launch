"""
اختبارات شاملة لنظام المواسم المالية وتقفيل المواسم وترحيل الأرصدة (المرحلة 1 من 4):
- ربط الفواتير والمرتجعات والدفعات تلقائياً بالموسم الحالي (is_current=True).
- حساب معاينة تقفيل الموسم (closing-preview) بدقة للعميل المدين والدائن والمتصفر.
- تنفيذ تقفيل الموسم ذرياً (close) وترحيل أرصدة العملاء (مدين ودائن) كـ CustomerSeasonOpeningBalance
  في الموسم الجديد وتصفية العملاء المختارين (settled_customers) على 0.
- منع إنشاء أو إلغاء أي فاتورة أو مرتجع أو دفعة داخل موسم مُقفل (400 بالرسالة العربية الصريحة).
- عزل أرصدة وكشف حساب الموسم القديم عن الموسم الجديد عبر ?season_id=<id>.
- فتح موسم جديد وتعيين موسم مفتوح كموسم حالي + رفض تعيين موسم مقفل كموسم حالي + أمان PostgreSQL FOR UPDATE.
"""
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AccountingSeason,
    Customer,
    CustomerPayment,
    CustomerSeasonOpeningBalance,
    FactoryBrand,
    FinishedGoodsStock,
    Invoice,
    ModelItem,
    Role,
    SalesReturnInvoice,
    SizeDef,
    UserProfile,
)
from .tests_phase1_2_production_auth_and_pg_safety import (
    enforce_postgresql_for_update_rules,
)


class AccountingSeasonsTests(TestCase):
    def setUp(self):
        self.size_def = SizeDef.objects.create(name='مقاسات مواسم', values='2, 4, 6, 8')
        self.factory = FactoryBrand.objects.create(name='مصنع المواسم')

        self.acc_role = Role.objects.create(
            name='محاسب شامل للمواسم',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.acc_user = UserProfile.objects.create(
            username='seasons_acc',
            real_name='سالم مدير الحسابات',
            role=self.acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.no_acc_role = Role.objects.create(
            name='موظف بدون صلاحية حسابات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': False,
                'accounting_cancel_invoice': False,
            },
        )
        self.no_acc_user = UserProfile.objects.create(
            username='no_acc_user',
            real_name='مستخدم عادي',
            role=self.no_acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.client_acc = APIClient()
        self.client_acc.credentials(HTTP_AUTHORIZATION=f'Bearer {self.acc_user.auth_token}')

        self.client_denied = APIClient()
        self.client_denied.credentials(HTTP_AUTHORIZATION=f'Bearer {self.no_acc_user.auth_token}')

        self.model_item = ModelItem.objects.create(
            model_code='901',
            model_type='شتوي أطفال',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
            design_notes='طقم شتوي 901',
        )
        self.stock = FinishedGoodsStock.objects.create(
            model=self.model_item,
            description='طقم شتوي قطن 901',
            total_received_pieces=500,
            total_sold_pieces=0,
            unit_price=Decimal('1000.00'),
        )

        # العملاء الأربعة للاختبار:
        # 1) عميل مدين سيُرحّل (عليه لنا)
        self.cust_debit = Customer.objects.create(
            name='عميل مدين مرحّل',
            discount_percentage=Decimal('10.00'),
            phone='01011111111',
        )
        # 2) عميل دائن سيُرحّل (ليه عندنا 100,000)
        self.cust_credit = Customer.objects.create(
            name='عميل دائن مرحّل',
            discount_percentage=Decimal('0.00'),
            phone='01022222222',
        )
        # 3) عميل مدين سيُصفّى نهائياً على 0 عند التقفيل
        self.cust_settle_debit = Customer.objects.create(
            name='عميل تصفية مدين',
            discount_percentage=Decimal('0.00'),
            phone='01033333333',
        )
        # 4) عميل دائن سيُصفّى نهائياً على 0 (رد رصيد دائن) عند التقفيل
        self.cust_settle_credit = Customer.objects.create(
            name='عميل تصفية دائن',
            discount_percentage=Decimal('0.00'),
            phone='01044444444',
        )

    def _create_invoice(self, customer, qty, season_id=None, invoice_date='2026-01-15'):
        payload = {
            'customer_id': customer.client_id,
            'invoice_date': invoice_date,
            'items': [{'model_code': self.model_item.model_code, 'quantity_pieces': qty}],
        }
        if season_id is not None:
            payload['season_id'] = season_id
        return self.client_acc.post('/api/accounting/invoices/', payload, format='json')

    def _create_return(self, customer, qty, season_id=None, return_date='2026-01-20'):
        payload = {
            'customer_id': customer.client_id,
            'return_date': return_date,
            'items': [{'model_code': self.model_item.model_code, 'quantity_pieces': qty}],
        }
        if season_id is not None:
            payload['season_id'] = season_id
        return self.client_acc.post('/api/accounting/returns/', payload, format='json')

    def _create_payment(self, customer, amount, season_id=None, payment_date='2026-01-25'):
        payload = {
            'customer_id': customer.client_id,
            'amount': str(amount),
            'payment_date': payment_date,
            'payment_method': 'cash',
        }
        if season_id is not None:
            payload['season_id'] = season_id
        return self.client_acc.post('/api/accounting/payments/', payload, format='json')

    def test_auto_attach_to_current_season_and_permissions(self):
        """
        التحقق من:
        - رفض الوصول 403 لغير من يملكون صلاحية الحسابات.
        - ربط الفواتير والمرتجعات والدفعات الجديدة تلقائياً بالموسم الحالي (is_current=True).
        - دقة الإحصائيات الملخصة في GET /api/accounting/seasons/.
        """
        res_denied = self.client_denied.get('/api/accounting/seasons/')
        self.assertEqual(res_denied.status_code, 403)

        res_seasons = self.client_acc.get('/api/accounting/seasons/')
        self.assertEqual(res_seasons.status_code, 200)
        self.assertGreaterEqual(len(res_seasons.data), 1)
        current_season = AccountingSeason.objects.get(is_current=True)
        self.assertEqual(current_season.status, AccountingSeason.STATUS_OPEN)

        with enforce_postgresql_for_update_rules():
            # فاتورة 10 قطع × 1000 = 10,000 قبل الخصم، خصم 10% => صافي 9,000
            inv_res = self._create_invoice(self.cust_debit, 10)
            self.assertEqual(inv_res.status_code, 201, inv_res.data)
            self.assertEqual(inv_res.data['season_id'], current_season.client_id)

            # مرتجع 2 قطعة × 1000 = 2,000 قبل الخصم، خصم 10% => صافي 1,800
            ret_res = self._create_return(self.cust_debit, 2)
            self.assertEqual(ret_res.status_code, 201, ret_res.data)
            self.assertEqual(ret_res.data['season_id'], current_season.client_id)

            # دفعة 3,200 => رصيد العميل المدين = 9000 - 1800 - 3200 = 4000
            pay_res = self._create_payment(self.cust_debit, Decimal('3200.00'))
            self.assertEqual(pay_res.status_code, 201, pay_res.data)
            self.assertEqual(pay_res.data['season_id'], current_season.client_id)

        self.assertEqual(Invoice.objects.get(pk=inv_res.data['db_id']).season_id, current_season.pk)
        self.assertEqual(
            SalesReturnInvoice.objects.get(pk=ret_res.data['db_id']).season_id, current_season.pk
        )
        self.assertEqual(
            CustomerPayment.objects.get(pk=pay_res.data['db_id']).season_id, current_season.pk
        )

        # التحقق من إحصائيات الموسم
        res_after = self.client_acc.get('/api/accounting/seasons/')
        self.assertEqual(res_after.status_code, 200)
        s_row = next(s for s in res_after.data if s['db_id'] == current_season.pk)
        self.assertEqual(s_row['active_customers_count'], 1)
        self.assertEqual(s_row['invoices_count'], 1)
        self.assertEqual(s_row['returns_count'], 1)
        self.assertEqual(s_row['payments_count'], 1)
        self.assertAlmostEqual(s_row['total_invoices'], 9000.0, places=2)
        self.assertAlmostEqual(s_row['total_returns'], 1800.0, places=2)
        self.assertAlmostEqual(s_row['total_payments'], 3200.0, places=2)
        self.assertAlmostEqual(s_row['net_balances'], 4000.0, places=2)

    def test_closing_preview_atomic_close_carry_forward_settlement_lock_and_isolation(self):
        """
        التحقق الكامل لدورة حياة تقفيل الموسم:
        1) إنشاء حركات للعميل المدين (+7,200) والدائن (-100,000) وعميلي التصفية (+5,000 و -15,000).
        2) التحقق من دقة closing-preview لكل عميل (opening + invoices - returns - payments).
        3) تنفيذ close ذرياً تحت حارس PostgreSQL:
           - ترحيل العميل المدين (+7,200) والدائن (-100,000) كـ CustomerSeasonOpeningBalance.
           - تصفية عميلي settled_customers على 0 بتسجيل دفعتي تصفية في الموسم المُقفل بدون ترحيلهما.
           - قفل الموسم القديم وتفعيل الموسم الجديد كـ is_current=True.
        4) منع إنشاء أو إلغاء أي فاتورة أو مرتجع أو دفعة داخل الموسم المقفل (400).
        5) التحقق من عزل الأرصدة وكشوف الحساب بين الموسم القديم (?season_id=old) والموسم الجديد (افتراضي).
        """
        season1 = AccountingSeason.objects.get(is_current=True)

        # 1. إعداد بيانات الموسم الأول
        # العميل المدين: فاتورة 10 قطع بخصم 10% = 9,000 | مرتجع 1 قطعة بخصم 10% = 900 | دفعة = 900 => رصيد = +7,200
        inv1_res = self._create_invoice(self.cust_debit, 10)
        self.assertEqual(inv1_res.status_code, 201)
        ret1_res = self._create_return(self.cust_debit, 1)
        self.assertEqual(ret1_res.status_code, 201)
        pay1_res = self._create_payment(self.cust_debit, Decimal('900.00'))
        self.assertEqual(pay1_res.status_code, 201)

        # العميل الدائن: دفعة مقدمة 100,000 بدون فواتير => رصيد = -100,000 (ليه عندنا 100 ألف)
        pay_credit_res = self._create_payment(self.cust_credit, Decimal('100000.00'))
        self.assertEqual(pay_credit_res.status_code, 201)

        # عميل التصفية المدين: فاتورة 5 قطع بدون خصم = 5,000 => رصيد = +5,000
        inv_sd_res = self._create_invoice(self.cust_settle_debit, 5)
        self.assertEqual(inv_sd_res.status_code, 201)

        # عميل التصفية الدائن: دفعة مقدمة 15,000 => رصيد = -15,000
        pay_sc_res = self._create_payment(self.cust_settle_credit, Decimal('15000.00'))
        self.assertEqual(pay_sc_res.status_code, 201)

        # 2. معاينة تقفيل الموسم
        preview_res = self.client_acc.get(
            f'/api/accounting/seasons/{season1.client_id}/closing-preview/'
        )
        self.assertEqual(preview_res.status_code, 200, preview_res.data)
        rows_by_cid = {r['customer_id']: r for r in preview_res.data['customers']}

        self.assertAlmostEqual(rows_by_cid[self.cust_debit.client_id]['closing_balance'], 7200.0, places=2)
        self.assertEqual(rows_by_cid[self.cust_debit.client_id]['balance_status'], 'debit')

        self.assertAlmostEqual(rows_by_cid[self.cust_credit.client_id]['closing_balance'], -100000.0, places=2)
        self.assertEqual(rows_by_cid[self.cust_credit.client_id]['balance_status'], 'credit')

        self.assertAlmostEqual(rows_by_cid[self.cust_settle_debit.client_id]['closing_balance'], 5000.0, places=2)
        self.assertAlmostEqual(rows_by_cid[self.cust_settle_credit.client_id]['closing_balance'], -15000.0, places=2)

        self.assertEqual(preview_res.data['summary']['debit_customers_count'], 2)
        self.assertEqual(preview_res.data['summary']['credit_customers_count'], 2)

        # 3. تنفيذ تقفيل الموسم ذرياً وترحيل الأرصدة وتصفية العميلين المختارين
        with enforce_postgresql_for_update_rules():
            close_res = self.client_acc.post(
                f'/api/accounting/seasons/{season1.client_id}/close/',
                {
                    'next_season_name': 'شتاء 2026',
                    'next_season_start_date': '2026-09-01',
                    'end_date': '2026-08-31',
                    'settled_customers': [
                        self.cust_settle_debit.client_id,
                        self.cust_settle_credit.client_id,
                    ],
                },
                format='json',
            )
        self.assertEqual(close_res.status_code, 200, close_res.data)

        season1.refresh_from_db()
        season2 = AccountingSeason.objects.get(pk=close_res.data['next_season']['db_id'])
        self.assertEqual(season1.status, AccountingSeason.STATUS_CLOSED)
        self.assertFalse(season1.is_current)
        self.assertIsNotNone(season1.closed_at)
        self.assertEqual(season2.name, 'شتاء 2026')
        self.assertEqual(season2.status, AccountingSeason.STATUS_OPEN)
        self.assertTrue(season2.is_current)
        self.assertEqual(AccountingSeason.objects.filter(is_current=True).count(), 1)

        # التحقق من أرصدة أول المدة المرحّلة في الموسم الجديد
        ob_debit = CustomerSeasonOpeningBalance.objects.get(season=season2, customer=self.cust_debit)
        self.assertEqual(ob_debit.opening_balance, Decimal('7200.00'))
        self.assertEqual(ob_debit.carried_from_season_id, season1.pk)

        ob_credit = CustomerSeasonOpeningBalance.objects.get(season=season2, customer=self.cust_credit)
        self.assertEqual(ob_credit.opening_balance, Decimal('-100000.00'))
        self.assertEqual(ob_credit.carried_from_season_id, season1.pk)

        # عملاء التصفية لا يُرحّلون للموسم الجديد وأرصدتهم في الموسم القديم أصبحت 0.00
        self.assertFalse(
            CustomerSeasonOpeningBalance.objects.filter(
                season=season2, customer=self.cust_settle_debit
            ).exists()
        )
        self.assertFalse(
            CustomerSeasonOpeningBalance.objects.filter(
                season=season2, customer=self.cust_settle_credit
            ).exists()
        )

        old_custs_res = self.client_acc.get(
            f'/api/accounting/customers/?season_id={season1.client_id}'
        )
        self.assertEqual(old_custs_res.status_code, 200)
        old_by_id = {c['id']: c for c in old_custs_res.data}
        self.assertAlmostEqual(old_by_id[self.cust_settle_debit.client_id]['current_balance'], 0.0, places=2)
        self.assertAlmostEqual(old_by_id[self.cust_settle_credit.client_id]['current_balance'], 0.0, places=2)
        self.assertAlmostEqual(old_by_id[self.cust_debit.client_id]['current_balance'], 7200.0, places=2)
        self.assertAlmostEqual(old_by_id[self.cust_credit.client_id]['current_balance'], -100000.0, places=2)

        # 4. منع إنشاء أو إلغاء أي فاتورة أو مرتجع أو دفعة داخل الموسم المقفل (400)
        blocked_inv = self._create_invoice(self.cust_debit, 1, season_id=season1.client_id)
        self.assertEqual(blocked_inv.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_inv.data['detail'])

        blocked_ret = self._create_return(self.cust_debit, 1, season_id=season1.client_id)
        self.assertEqual(blocked_ret.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_ret.data['detail'])

        blocked_pay = self._create_payment(self.cust_debit, Decimal('100.00'), season_id=season1.client_id)
        self.assertEqual(blocked_pay.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_pay.data['detail'])

        blocked_cancel_inv = self.client_acc.post(
            f"/api/accounting/invoices/{inv1_res.data['id']}/cancel/",
            {'cancel_reason': 'تجربة'},
            format='json',
        )
        self.assertEqual(blocked_cancel_inv.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_cancel_inv.data['detail'])

        blocked_cancel_ret = self.client_acc.post(
            f"/api/accounting/returns/{ret1_res.data['id']}/cancel/",
            {'cancel_reason': 'تجربة'},
            format='json',
        )
        self.assertEqual(blocked_cancel_ret.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_cancel_ret.data['detail'])

        blocked_cancel_pay = self.client_acc.post(
            f"/api/accounting/payments/{pay1_res.data['id']}/cancel/",
            {'cancel_reason': 'تجربة'},
            format='json',
        )
        self.assertEqual(blocked_cancel_pay.status_code, 400)
        self.assertIn('مُقفل ومؤرشف للقراءة فقط', blocked_cancel_pay.data['detail'])

        # 5. عزل أرصدة وكشف حساب الموسم الجديد عن الموسم القديم
        # إصدار فاتورة جديدة في الموسم الجديد للعميل الدائن بقيمة 25,000 (25 قطعة × 1000 بدون خصم)
        # رصيده الجديد يجب أن يكون: -100,000 (أول مدة) + 25,000 (فاتورة) = -75,000
        new_inv_res = self._create_invoice(self.cust_credit, 25, invoice_date='2026-09-05')
        self.assertEqual(new_inv_res.status_code, 201, new_inv_res.data)
        self.assertEqual(new_inv_res.data['season_id'], season2.client_id)

        # قائمة العملاء بدون season_id ترجع الموسم الجديد (season2) افتراضياً
        new_custs_res = self.client_acc.get('/api/accounting/customers/')
        self.assertEqual(new_custs_res.status_code, 200)
        new_by_id = {c['id']: c for c in new_custs_res.data}
        self.assertAlmostEqual(new_by_id[self.cust_credit.client_id]['opening_balance'], -100000.0, places=2)
        self.assertAlmostEqual(new_by_id[self.cust_credit.client_id]['total_sales'], 25000.0, places=2)
        self.assertAlmostEqual(new_by_id[self.cust_credit.client_id]['current_balance'], -75000.0, places=2)
        self.assertAlmostEqual(new_by_id[self.cust_debit.client_id]['opening_balance'], 7200.0, places=2)
        self.assertAlmostEqual(new_by_id[self.cust_debit.client_id]['total_sales'], 0.0, places=2)
        self.assertAlmostEqual(new_by_id[self.cust_debit.client_id]['current_balance'], 7200.0, places=2)

        # كشف حساب العميل الدائن في الموسم الجديد
        stmt_new = self.client_acc.get(
            f'/api/accounting/customers/{self.cust_credit.client_id}/statement/'
        )
        self.assertEqual(stmt_new.status_code, 200)
        self.assertEqual(stmt_new.data['season']['id'], season2.client_id)
        self.assertIsNotNone(stmt_new.data['opening_balance_detail'])
        self.assertAlmostEqual(stmt_new.data['opening_balance_detail']['amount'], -100000.0, places=2)
        self.assertEqual(
            stmt_new.data['opening_balance_detail']['carried_from_season_id'],
            season1.client_id,
        )
        self.assertEqual(len(stmt_new.data['entries']), 1)
        self.assertAlmostEqual(stmt_new.data['entries'][0]['running_balance'], -75000.0, places=2)
        self.assertAlmostEqual(stmt_new.data['summary']['opening_balance'], -100000.0, places=2)
        self.assertAlmostEqual(stmt_new.data['summary']['current_balance'], -75000.0, places=2)

        # كشف حساب العميل الدائن في الموسم القديم (أرشيف) معزول تماماً عن فاتورة الموسم الجديد
        stmt_old = self.client_acc.get(
            f'/api/accounting/customers/{self.cust_credit.client_id}/statement/?season_id={season1.client_id}'
        )
        self.assertEqual(stmt_old.status_code, 200)
        self.assertEqual(stmt_old.data['season']['id'], season1.client_id)
        self.assertIsNone(stmt_old.data['opening_balance_detail'])
        self.assertEqual(len(stmt_old.data['entries']), 1)  # دفعة الـ 100 ألف فقط
        self.assertAlmostEqual(stmt_old.data['summary']['current_balance'], -100000.0, places=2)

        # فلترة الفواتير والمرتجعات والدفعات حسب season_id
        inv_s2 = self.client_acc.get('/api/accounting/invoices/')
        self.assertEqual(len(inv_s2.data), 1)
        self.assertEqual(inv_s2.data[0]['id'], new_inv_res.data['id'])

        inv_s1 = self.client_acc.get(f'/api/accounting/invoices/?season_id={season1.client_id}')
        self.assertEqual(len(inv_s1.data), 2)

        ret_s2 = self.client_acc.get('/api/accounting/sales-returns/')
        self.assertEqual(len(ret_s2.data), 0)
        ret_s1 = self.client_acc.get(f'/api/accounting/sales-returns/?season_id={season1.client_id}')
        self.assertEqual(len(ret_s1.data), 1)

        pay_s2 = self.client_acc.get('/api/accounting/payments/')
        self.assertEqual(len(pay_s2.data), 0)
        pay_s1 = self.client_acc.get(f'/api/accounting/payments/?season_id={season1.client_id}')
        # 3 دفعات أصلية + 2 دفعتي تصفية نهائية = 5
        self.assertEqual(len(pay_s1.data), 5)

    def test_create_season_and_set_current_rules(self):
        """التحقق من فتح موسم جديد وتعيين موسم مفتوح كموسم حالي ورفض تعيين موسم مقفل."""
        create_res = self.client_acc.post(
            '/api/accounting/seasons/',
            {
                'name': 'صيف 2027',
                'start_date': '2027-03-01',
                'notes': 'موسم مستقبلي',
                'set_as_current': False,
            },
            format='json',
        )
        self.assertEqual(create_res.status_code, 201, create_res.data)
        self.assertFalse(create_res.data['is_current'])

        # تعيين الموسم المفتوح كموسم حالي
        set_res = self.client_acc.post(
            f"/api/accounting/seasons/{create_res.data['id']}/set-current/",
            {},
            format='json',
        )
        self.assertEqual(set_res.status_code, 200)
        self.assertTrue(set_res.data['is_current'])
        self.assertEqual(AccountingSeason.objects.filter(is_current=True).count(), 1)

        # رفض تعيين موسم مقفل كموسم حالي
        closed_season = AccountingSeason.objects.create(
            name='موسم قديم مقفل',
            status=AccountingSeason.STATUS_CLOSED,
            is_current=False,
        )
        bad_set = self.client_acc.post(
            f'/api/accounting/seasons/{closed_season.client_id}/set-current/',
            {},
            format='json',
        )
        self.assertEqual(bad_set.status_code, 400)

    def test_season_admin_and_customer_balance_permissions(self):
        """
        التحقق من صلاحيات المواسم وتقفيلها:
        - موظف الفواتير فقط يُمنع من closing-preview (كشف أرصدة العملاء) ومن إنشاء/تعديل/تبديل/تقفيل المواسم (403).
        - موظف العملاء بدون صلاحية الإدارة العليا يُسمح له بـ closing-preview ويُمنع من الكتابة والتقفيل (403).
        - صاحب صلاحية manage_permissions أو accounting_cancel_invoice يُسمح له بإدارة المواسم.
        """
        season = AccountingSeason.objects.create(
            name='موسم صلاحيات 2026',
            status=AccountingSeason.STATUS_OPEN,
            is_current=True,
            created_by=self.acc_user,
        )

        inv_only_role = Role.objects.create(
            name='فواتير فقط مواسم',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': True,
                'accounting_cancel_invoice': False,
            },
        )
        inv_only_user = UserProfile.objects.create(
            username='seasons_inv_only',
            real_name='موظف فواتير',
            role=inv_only_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        client_inv_only = APIClient()
        client_inv_only.credentials(HTTP_AUTHORIZATION=f'Bearer {inv_only_user.auth_token}')

        cust_only_role = Role.objects.create(
            name='عملاء بدون إلغاء مواسم',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': False,
                'accounting_cancel_invoice': False,
            },
        )
        cust_only_user = UserProfile.objects.create(
            username='seasons_cust_only',
            real_name='موظف عملاء',
            role=cust_only_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        client_cust_only = APIClient()
        client_cust_only.credentials(HTTP_AUTHORIZATION=f'Bearer {cust_only_user.auth_token}')

        admin_role = Role.objects.create(
            name='مدير صلاحيات بدون إلغاء فواتير',
            permissions_json={
                'manage_permissions': True,
                'accounting_customers': False,
                'accounting_invoices': False,
                'accounting_cancel_invoice': False,
            },
        )
        admin_user = UserProfile.objects.create(
            username='seasons_admin_mgr',
            real_name='مدير النظام',
            role=admin_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        client_admin = APIClient()
        client_admin.credentials(HTTP_AUTHORIZATION=f'Bearer {admin_user.auth_token}')

        # موظف الفواتير فقط: GET مسموح، وكل العمليات الحساسة + closing-preview مرفوضة (403)
        self.assertEqual(client_inv_only.get('/api/accounting/seasons/').status_code, 200)
        self.assertEqual(
            client_inv_only.get(f'/api/accounting/seasons/{season.client_id}/closing-preview/').status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post('/api/accounting/seasons/', {'name': 'موسم غير مصرح'}, format='json').status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.patch(
                f'/api/accounting/seasons/{season.client_id}/', {'notes': 'محاولة'}, format='json'
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(f'/api/accounting/seasons/{season.client_id}/set-current/', {}, format='json').status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.post(
                f'/api/accounting/seasons/{season.client_id}/close/',
                {'next_season_name': 'موسم تالي'},
                format='json',
            ).status_code,
            403,
        )

        # موظف العملاء بدون إدارة عليا: closing-preview مسموح (200)، والكتابة والتقفيل مرفوضة (403)
        self.assertEqual(
            client_cust_only.get(f'/api/accounting/seasons/{season.client_id}/closing-preview/').status_code,
            200,
        )
        self.assertEqual(
            client_cust_only.post('/api/accounting/seasons/', {'name': 'موسم غير مصرح 2'}, format='json').status_code,
            403,
        )
        self.assertEqual(
            client_cust_only.post(
                f'/api/accounting/seasons/{season.client_id}/close/',
                {'next_season_name': 'موسم تالي'},
                format='json',
            ).status_code,
            403,
        )

        # مدير الصلاحيات (manage_permissions=True) ينجح في معاينة التقفيل والإنشاء والتعديل مع أمان FOR UPDATE
        self.assertEqual(
            client_admin.get(f'/api/accounting/seasons/{season.client_id}/closing-preview/').status_code,
            200,
        )
        with enforce_postgresql_for_update_rules():
            created = client_admin.post(
                '/api/accounting/seasons/',
                {'name': 'موسم مدير 2027', 'set_as_current': False},
                format='json',
            )
            self.assertEqual(created.status_code, 201, created.data)
            patched = client_admin.patch(
                f"/api/accounting/seasons/{created.data['id']}/",
                {'notes': 'ملاحظة محدّثة بأمان'},
                format='json',
            )
            self.assertEqual(patched.status_code, 200, patched.data)
