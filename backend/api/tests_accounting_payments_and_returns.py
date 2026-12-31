"""
اختبارات متكاملة لقسم الحسابات — الدفعات/التحصيلات وكشف الحساب وفواتير مرتجع المبيعات:
- تسجيل دفعات العملاء (نقدي، تحويل بنكي، شيك) بترقيم تسلسلي ذري يبدأ من 5001 وإلغاؤها.
- دقة Decimal في CustomerSerializer (total_sales / total_returns / total_payments / current_balance)
  ومنع أي خطأ ضرب ديكارتي (Cartesian Product) عند تعدد الفواتير والمرتجعات والدفعات.
- كشف الحساب الزمني (/api/accounting/customers/<id>/statement/) بالرصيد التراكمي (running_balance).
- التحقق الصارم لفاتورة مرتجع المبيعات (lookup-customer-model + رفض موديل لم يشتره العميل 400
  + رفض تجاوز صافي الكمية المشتراة 400 + إرجاع ذري لمخزن الإنتاج التام + إلغاء المرتجع والتحقق من المخزون).
- التشغيل تحت حارس PostgreSQL الصارم (enforce_postgresql_for_update_rules) بحساب Sudo وحساب عادي.
- اختبار Server-Side AuditLog Masking وحماية ?search= (Search-Oracle) على الدفعات والمرتجعات.
"""
from decimal import Decimal
import json
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .audit_utils import ACCOUNTING_AUDIT_MASKED_MESSAGE, ACCOUNTING_AUDIT_SECTION
from .models import (
    AuditLog,
    Customer,
    CustomerPayment,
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


class AccountingPaymentsAndReturnsTests(TestCase):
    def setUp(self):
        self.size_def = SizeDef.objects.create(name='أطفال وسط', values='4, 6, 8, 10')
        self.factory = FactoryBrand.objects.create(
            name='مصنع جونيور ستار',
            logo_url='https://cdn.example.com/junior-star.png',
        )

        # 1. حساب Sudo بكلمة مرور حقيقية لاختبار مسار المصادقة الحقيقي
        self.sudo_password = 'SudoPass!2026'
        self.sudo_user = UserProfile(
            client_id='user-sudo',
            username='sudo',
            real_name='حساب الطوارئ',
            is_sudo=True,
            is_active=True,
        )
        self.sudo_user.set_password(self.sudo_password)
        self.sudo_user.save()

        # 2. محاسب كامل الصلاحيات (غير sudo لتوليد AuditLog)
        self.accountant_password = 'AccPass!2026'
        self.accountant_role = Role.objects.create(
            name='مدير حسابات شامل',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.accountant_user = UserProfile(
            username='chief_acc',
            real_name='أحمد مدير الحسابات',
            role=self.accountant_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        self.accountant_user.set_password(self.accountant_password)
        self.accountant_user.save()

        # 3. موظف فواتير فقط (بدون صلاحية عملاء وبدون صلاحية إلغاء)
        self.clerk_role = Role.objects.create(
            name='موظف فواتير ومرتجعات بدون إلغاء',
            permissions_json={
                'accounting_invoices': True,
                'accounting_customers': False,
                'accounting_cancel_invoice': False,
            },
        )
        self.clerk_user = UserProfile.objects.create(
            username='sales_clerk',
            real_name='كريم موظف الفواتير',
            role=self.clerk_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 4. مراجع سجل تدقيق بدون أي صلاحية حسابات (لاختبار Server-Side Masking)
        self.auditor_role = Role.objects.create(
            name='مراجع عام بدون حسابات',
            permissions_json={
                'view_audit_logs': True,
                'accounting_customers': False,
                'accounting_invoices': False,
                'accounting_cancel_invoice': False,
            },
        )
        self.auditor_user = UserProfile.objects.create(
            username='external_auditor',
            real_name='رامي المراجع',
            role=self.auditor_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # موديلات مخزن الإنتاج التام (أحدها بمصنع وآخر بدون مصنع لاختبار nullable FK)
        self.model_a = ModelItem.objects.create(
            model_code='401',
            model_type='أولادي صيفي',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
            design_notes='طقم قطن 401',
        )
        self.stock_a = FinishedGoodsStock.objects.create(
            model=self.model_a,
            description='طقم أولادي قطن 401',
            total_received_pieces=100,
            total_sold_pieces=0,
            unit_price=Decimal('200.00'),
        )

        self.model_b = ModelItem.objects.create(
            model_code='402',
            model_type='بناتي صيفي',
            factory=None,  # عمداً NULL لاختبار أمان PostgreSQL FOR UPDATE
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
            design_notes='فستان قطن 402',
        )
        self.stock_b = FinishedGoodsStock.objects.create(
            model=self.model_b,
            description='فستان بناتي 402',
            total_received_pieces=80,
            total_sold_pieces=0,
            unit_price=Decimal('133.33'),
        )

        self.model_unbought = ModelItem.objects.create(
            model_code='499',
            model_type='موديل غير مشترى',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
        )
        self.stock_unbought = FinishedGoodsStock.objects.create(
            model=self.model_unbought,
            description='موديل لم يشتره العميل 499',
            total_received_pieces=50,
            total_sold_pieces=0,
            unit_price=Decimal('300.00'),
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        cli = APIClient()
        cli.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return cli

    def _login_client(self, username: str, password: str) -> APIClient:
        cli = APIClient()
        res = cli.post(
            '/api/auth/login/',
            {'username': username, 'password': password},
            format='json',
        )
        self.assertEqual(res.status_code, 200, f'فشل تسجيل الدخول لـ {username}: {res.data}')
        cli.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['token']}")
        return cli

    def test_payments_balances_statement_and_no_cartesian_product(self):
        """
        التحقق من:
        - تسجيل دفعات (نقدي، تحويل بنكي، شيك) بترقيم تسلسلي 5001 -> 5002 -> 5003.
        - دقة total_sales, total_returns, total_payments, current_balance مع تعدد المستندات.
        - دقة كشف الحساب والرصيد التراكمي running_balance.
        - إلغاء دفعة وتحديث الرصيد تلقائياً + الترتيب حسب الرصيد.
        """
        cli = self._client_for(self.accountant_user)

        c1 = cli.post(
            '/api/accounting/customers/',
            {'name': 'مؤسسة التميز', 'discount_percentage': 10, 'phone': '01011112222'},
            format='json',
        ).data
        c2 = cli.post(
            '/api/accounting/customers/',
            {'name': 'محلات الرواد', 'discount_percentage': 0},
            format='json',
        ).data

        # فاتورة 1 للعميل c1: 10 * 200 = 2000 - 10% = 1800.00
        inv1 = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c1['id'],
                'invoice_date': '2026-11-01',
                'items': [{'model_code': '401', 'quantity_pieces': 10}],
            },
            format='json',
        )
        self.assertEqual(inv1.status_code, 201)

        # فاتورة 2 للعميل c1: 3 * 133.33 = 399.99 - 10% (40.00) = 359.99
        inv2 = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c1['id'],
                'invoice_date': '2026-11-05',
                'items': [{'model_code': '402', 'quantity_pieces': 3}],
            },
            format='json',
        )
        self.assertEqual(inv2.status_code, 201)
        # إجمالي مبيعات c1 = 1800.00 + 359.99 = 2159.99

        # فاتورة للعميل c2 بقيمة 400.00
        cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c2['id'],
                'invoice_date': '2026-11-02',
                'items': [{'model_code': '401', 'quantity_pieces': 2}],
            },
            format='json',
        )

        # رفض دفعة بمبلغ 0 أو سالب أو طريقة دفع غير صالحة
        bad_zero = cli.post(
            '/api/accounting/payments/',
            {'customer_id': c1['id'], 'amount': 0, 'payment_method': 'cash'},
            format='json',
        )
        self.assertEqual(bad_zero.status_code, 400)
        bad_neg = cli.post(
            '/api/accounting/payments/',
            {'customer_id': c1['id'], 'amount': -100, 'payment_method': 'cash'},
            format='json',
        )
        self.assertEqual(bad_neg.status_code, 400)

        # دفعة #5001 (نقدي) بمبلغ 500.00 بتاريخ 2026-11-03
        p1 = cli.post(
            '/api/accounting/payments/',
            {
                'customer_id': c1['id'],
                'amount': '500.00',
                'payment_date': '2026-11-03',
                'payment_method': 'cash',
                'notes': 'دفعة نقدية أولى',
            },
            format='json',
        )
        self.assertEqual(p1.status_code, 201)
        self.assertEqual(p1.data['payment_number'], 5001)
        self.assertEqual(p1.data['payment_method'], 'cash')

        # دفعة #5002 (تحويل بنكي) بمبلغ 600.50 بتاريخ 2026-11-06
        p2 = cli.post(
            '/api/accounting/payments/',
            {
                'customer_id': c1['id'],
                'amount': '600.50',
                'payment_date': '2026-11-06',
                'payment_method': 'bank_transfer',
                'reference_number': 'TRF-9988',
            },
            format='json',
        )
        self.assertEqual(p2.status_code, 201)
        self.assertEqual(p2.data['payment_number'], 5002)
        self.assertEqual(p2.data['reference_number'], 'TRF-9988')

        # دفعة #5003 (شيك) بمبلغ 250.00 بتاريخ 2026-11-08 مع تاريخ استحقاق
        p3 = cli.post(
            '/api/accounting/payments/',
            {
                'customer_id': c1['id'],
                'amount': '250.00',
                'payment_date': '2026-11-08',
                'payment_method': 'cheque',
                'reference_number': 'CHQ-7711',
                'cheque_due_date': '2026-12-15',
            },
            format='json',
        )
        self.assertEqual(p3.status_code, 201)
        self.assertEqual(p3.data['payment_number'], 5003)
        self.assertEqual(p3.data['cheque_due_date'], '2026-12-15')

        # مرتجع مبيعات #2001 بمقدار 2 قطعة من 401 (2 * 200 = 400 - 10% = 360.00) بتاريخ 2026-11-07
        ret1 = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': c1['id'],
                'return_date': '2026-11-07',
                'items': [{'model_code': '401', 'quantity_pieces': 2}],
                'reason': 'مقاس غير مطلوب',
            },
            format='json',
        )
        self.assertEqual(ret1.status_code, 201)
        self.assertEqual(ret1.data['return_number'], 2001)
        self.assertEqual(ret1.data['total_amount'], 360.0)

        # التحقق من CustomerSerializer (تعدد فواتير + مرتجع + 3 دفعات -> بدون أي ضرب ديكارتي!)
        # total_sales = 2159.99
        # total_returns = 360.00
        # total_payments = 500.00 + 600.50 + 250.00 = 1350.50
        # current_balance = 2159.99 - 360.00 - 1350.50 = 449.49
        list_res = cli.get('/api/accounting/customers/?sort=balance_desc')
        self.assertEqual(list_res.status_code, 200)
        self.assertEqual(list_res.data[0]['id'], c1['id'])  # 449.49 > 400.00
        self.assertEqual(list_res.data[0]['total_sales'], 2159.99)
        self.assertEqual(list_res.data[0]['total_returns'], 360.0)
        self.assertEqual(list_res.data[0]['total_payments'], 1350.5)
        self.assertEqual(list_res.data[0]['current_balance'], 449.49)

        list_asc = cli.get('/api/accounting/customers/?sort=balance_asc')
        self.assertEqual(list_asc.data[0]['id'], c2['id'])  # 400.00 < 449.49

        # التحقق من كشف الحساب والرصيد التراكمي الزمني
        stmt_res = cli.get(f"/api/accounting/customers/{c1['id']}/statement/")
        self.assertEqual(stmt_res.status_code, 200)
        summary = stmt_res.data['summary']
        self.assertEqual(summary['total_sales'], 2159.99)
        self.assertEqual(summary['total_returns'], 360.0)
        self.assertEqual(summary['total_payments'], 1350.5)
        self.assertEqual(summary['current_balance'], 449.49)

        entries = stmt_res.data['entries']
        self.assertEqual(len(entries), 6)
        # التسلسل الزمني المتوقع للرصيد التراكمي:
        # 1) 11-01 فاتورة #1001 (+1800.00) -> 1800.00
        # 2) 11-03 دفعة #5001 (-500.00) -> 1300.00
        # 3) 11-05 فاتورة #1002 (+359.99) -> 1659.99
        # 4) 11-06 دفعة #5002 (-600.50) -> 1059.49
        # 5) 11-07 مرتجع #2001 (-360.00) -> 699.49
        # 6) 11-08 دفعة #5003 (-250.00) -> 449.49
        expected_running = [1800.0, 1300.0, 1659.99, 1059.49, 699.49, 449.49]
        self.assertEqual([e['running_balance'] for e in entries], expected_running)

        # صلاحية إلغاء الدفعة: موظف بدون accounting_cancel_invoice -> 403
        clerk_cli = self._client_for(self.clerk_user)
        self.assertEqual(
            clerk_cli.post(
                f"/api/accounting/payments/{p3.data['id']}/cancel/",
                {'cancel_reason': 'تجربة'},
                format='json',
            ).status_code,
            403,
        )

        # إلغاء الدفعة #5003 (250.00) من المحاسب -> الرصيد يعود 699.49
        cancel_p3 = cli.post(
            f"/api/accounting/payments/{p3.data['id']}/cancel/",
            {'cancel_reason': 'شيك مرتد'},
            format='json',
        )
        self.assertEqual(cancel_p3.status_code, 200)
        self.assertEqual(cancel_p3.data['status'], 'cancelled')

        stmt_after = cli.get(f"/api/accounting/customers/{c1['id']}/statement/")
        self.assertEqual(stmt_after.data['summary']['total_payments'], 1100.5)
        self.assertEqual(stmt_after.data['summary']['current_balance'], 699.49)
        self.assertEqual(len(stmt_after.data['entries']), 5)

    def test_sales_return_strict_validation_atomic_stock_and_cancel(self):
        """
        التحقق من:
        - رفض مرتجع لموديل لم يشتره العميل (400) برسالة عربية واضحة.
        - رفض كمية مرتجعة أكبر من صافي ما اشتراه العميل (400) (بما في ذلك تكرار الموديل في سطرين).
        - نجاح المرتجع وإعادة القطع ذرياً لـ FinishedGoodsStock وخصم قيمته من رصيد العميل.
        - رفض الإرجاع بعد استنفاد كامل الكمية المشتراة.
        - إلغاء المرتجع: رفضه إذا بيعت القطع ولم تعد متاحة، وقبوله عند التوفر مع إعادة الخصم.
        """
        cli = self._client_for(self.accountant_user)

        next_ret = cli.get('/api/accounting/returns/next-number/')
        self.assertEqual(next_ret.status_code, 200)
        self.assertEqual(next_ret.data['next_return_number'], 2001)

        cust = Customer.objects.create(
            name='معرض الأمل', discount_percentage=Decimal('10.00')
        )
        other_cust = Customer.objects.create(
            name='معرض آخر', discount_percentage=Decimal('0.00')
        )

        # العميل يشتري 10 قطع من 401 (المتاح يصبح 90، المباع 10)
        inv = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 10}],
            },
            format='json',
        )
        self.assertEqual(inv.status_code, 201)
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 10)
        self.assertEqual(self.stock_a.available_pieces, 90)

        # 1. lookup لموديل لم يشتره العميل -> 400 برسالة واضحة
        bad_lookup = cli.get(
            f'/api/accounting/returns/lookup-customer-model/?customer_id={cust.client_id}&code=499'
        )
        self.assertEqual(bad_lookup.status_code, 400)
        self.assertIn('لم يشترِ هذا الموديل من قبل', bad_lookup.data['detail'])

        # 2. POST لموديل لم يشتره العميل -> 400
        bad_post_unbought = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '499', 'quantity_pieces': 1}],
            },
            format='json',
        )
        self.assertEqual(bad_post_unbought.status_code, 400)
        self.assertIn('لم يشترِ هذا الموديل من قبل', bad_post_unbought.data['detail'])

        # 3. عميل آخر لم يشترِ 401 -> 400
        bad_other_cust = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': other_cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 1}],
            },
            format='json',
        )
        self.assertEqual(bad_other_cust.status_code, 400)

        # 4. lookup صحيح للعميل للموديل 401
        ok_lookup = cli.get(
            f'/api/accounting/returns/lookup-customer-model/?customer_id={cust.client_id}&code=401'
        )
        self.assertEqual(ok_lookup.status_code, 200)
        self.assertEqual(ok_lookup.data['total_purchased_pieces'], 10)
        self.assertEqual(ok_lookup.data['total_returned_pieces'], 0)
        self.assertEqual(ok_lookup.data['returnable_pieces'], 10)
        self.assertEqual(ok_lookup.data['unit_price'], 200.0)
        self.assertEqual(ok_lookup.data['discount_percentage'], 10.0)

        # 5. رفض كمية أكبر من المشترى (بما في ذلك سطرين مكررين مجموعهما 11 > 10)
        over_ret = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust.client_id,
                'items': [
                    {'model_code': '401', 'quantity_pieces': 6},
                    {'model_code': '401', 'quantity_pieces': 5},
                ],
            },
            format='json',
        )
        self.assertEqual(over_ret.status_code, 400)
        self.assertEqual(SalesReturnInvoice.objects.count(), 0)

        # 6. نجاح مرتجع أول (#2001): 6 قطع من 401 -> 6*200 = 1200 - 10% = 1080.00
        ret1 = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 6}],
                'reason': 'تعديل طلبية',
            },
            format='json',
        )
        self.assertEqual(ret1.status_code, 201)
        self.assertEqual(ret1.data['return_number'], 2001)
        self.assertEqual(ret1.data['total_amount'], 1080.0)

        # تحقق من عودة 6 قطع فوراً لمخزن الإنتاج التام (المباع 4، المتاح 96)
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 4)
        self.assertEqual(self.stock_a.available_pieces, 96)

        # تحقق من خصم المرتجع من رصيد العميل (1800 - 1080 = 720)
        cust_detail = cli.get(f'/api/accounting/customers/{cust.client_id}/')
        self.assertEqual(cust_detail.data['current_balance'], 720.0)

        # 7. محاولة إرجاع 5 قطع أخرى (المتبقي للإرجاع 4 فقط) -> 400
        over_second = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 5}],
            },
            format='json',
        )
        self.assertEqual(over_second.status_code, 400)

        # 8. إرجاع الـ 4 قطع المتبقية (#2002) -> الرصيد 0، والمخزن التام 100
        ret2 = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 4}],
            },
            format='json',
        )
        self.assertEqual(ret2.status_code, 201)
        self.assertEqual(ret2.data['return_number'], 2002)
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 0)
        self.assertEqual(self.stock_a.available_pieces, 100)

        # 9. lookup بعد إرجاع كامل الكمية -> 400 برسالة استنفاد الكمية
        exhausted = cli.get(
            f'/api/accounting/returns/lookup-customer-model/?customer_id={cust.client_id}&code=401'
        )
        self.assertEqual(exhausted.status_code, 400)
        self.assertIn('تم إرجاع كامل الكمية المشتراة', exhausted.data['detail'])

        # 10. رفض إلغاء المرتجع لغير المخول (403)
        clerk_cli = self._client_for(self.clerk_user)
        self.assertEqual(
            clerk_cli.post(
                f"/api/accounting/returns/{ret2.data['id']}/cancel/",
                {'cancel_reason': 'محاولة'},
                format='json',
            ).status_code,
            403,
        )

        # 11. اختبار رفض إلغاء المرتجع لو بيعت القطع ولم تعد متاحة في المخزن التام
        # نبيع 98 قطعة لعميل آخر فيصبح المتاح 2 قطعة فقط (< 4 قطع مطلوبة لإلغاء ret2)
        big_sale = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': other_cust.client_id,
                'items': [{'model_code': '401', 'quantity_pieces': 98}],
            },
            format='json',
        )
        self.assertEqual(big_sale.status_code, 201)
        cancel_blocked = cli.post(
            f"/api/accounting/returns/{ret2.data['id']}/cancel/",
            {'cancel_reason': 'محاولة إلغاء بدون رصيد كافٍ'},
            format='json',
        )
        self.assertEqual(cancel_blocked.status_code, 400)

        # نلغي الفاتورة الكبيرة فيعود المخزون 100 ثم نلغي المرتجع #2002 بنجاح
        cli.post(
            f"/api/accounting/invoices/{big_sale.data['id']}/cancel/",
            {'cancel_reason': 'تراجع'},
            format='json',
        )
        cancel_ok = cli.post(
            f"/api/accounting/returns/{ret2.data['id']}/cancel/",
            {'cancel_reason': 'خطأ إدخال'},
            format='json',
        )
        self.assertEqual(cancel_ok.status_code, 200)
        self.assertEqual(cancel_ok.data['status'], 'cancelled')
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 4)
        self.assertEqual(self.stock_a.available_pieces, 96)

        # رصيد العميل يعود 720.00 بعد إلغاء المرتجع #2002
        cust_after_cancel = cli.get(f'/api/accounting/customers/{cust.client_id}/')
        self.assertEqual(cust_after_cancel.data['current_balance'], 720.0)

    def test_postgres_for_update_guard_with_sudo_and_regular_user(self):
        """
        التحقق من نجاح كامل مسارات الدفعات والمرتجعات والإلغاء تحت حارس PostgreSQL
        (enforce_postgresql_for_update_rules) بحساب Sudo وبحساب مستخدم عادي
        بما في ذلك موديل بدون مصنع (factory=None).
        """
        actors = [
            ('Sudo', self._login_client('sudo', self.sudo_password), self.sudo_user),
            (
                'RegularAccountant',
                self._login_client('chief_acc', self.accountant_password),
                self.accountant_user,
            ),
        ]

        with enforce_postgresql_for_update_rules():
            for label, cli, expected_actor in actors:
                cust_res = cli.post(
                    '/api/accounting/customers/',
                    {'name': f'عميل {label}', 'discount_percentage': 5},
                    format='json',
                )
                self.assertEqual(cust_res.status_code, 201, f'[{label}] create customer failed')
                cust_id = cust_res.data['id']

                # فاتورة بيع على الموديل 402 الذي factory=None
                inv_res = cli.post(
                    '/api/accounting/invoices/',
                    {
                        'customer_id': cust_id,
                        'items': [{'model_code': '402', 'quantity_pieces': 5}],
                    },
                    format='json',
                )
                self.assertEqual(inv_res.status_code, 201, f'[{label}] create invoice failed')

                # دفعة + إلغاء دفعة تحت حارس PostgreSQL
                pay_res = cli.post(
                    '/api/accounting/payments/',
                    {
                        'customer_id': cust_id,
                        'amount': '100.00',
                        'payment_method': 'cash',
                    },
                    format='json',
                )
                self.assertEqual(pay_res.status_code, 201, f'[{label}] create payment failed')
                pay_obj = CustomerPayment.objects.get(payment_number=pay_res.data['payment_number'])
                self.assertEqual(pay_obj.created_by_id, expected_actor.pk)

                cancel_pay = cli.post(
                    f"/api/accounting/payments/{pay_res.data['id']}/cancel/",
                    {'cancel_reason': f'إلغاء {label}'},
                    format='json',
                )
                self.assertEqual(cancel_pay.status_code, 200, f'[{label}] cancel payment failed')
                pay_obj.refresh_from_db()
                self.assertEqual(pay_obj.cancelled_by_id, expected_actor.pk)

                # فاتورة مرتجع + إلغاء مرتجع تحت حارس PostgreSQL (على موديل factory=None)
                ret_res = cli.post(
                    '/api/accounting/returns/',
                    {
                        'customer_id': cust_id,
                        'items': [{'model_code': '402', 'quantity_pieces': 2}],
                    },
                    format='json',
                )
                self.assertEqual(ret_res.status_code, 201, f'[{label}] create return failed')
                ret_obj = SalesReturnInvoice.objects.get(return_number=ret_res.data['return_number'])
                self.assertEqual(ret_obj.created_by_id, expected_actor.pk)

                cancel_ret = cli.post(
                    f"/api/accounting/returns/{ret_res.data['id']}/cancel/",
                    {'cancel_reason': f'إلغاء مرتجع {label}'},
                    format='json',
                )
                self.assertEqual(cancel_ret.status_code, 200, f'[{label}] cancel return failed')
                ret_obj.refresh_from_db()
                self.assertEqual(ret_obj.cancelled_by_id, expected_actor.pk)

    def test_server_side_audit_log_masking_on_payments_and_returns(self):
        """
        اختبار الأمان الحرج:
        - جميع عمليات الدفعات والمرتجعات تُسجّل في AuditLog تحت section='accounting'.
        - المراجع بدون صلاحية حسابات يرى بيانات مشوّشة بالكامل (***) دون تسرب أي مبلغ أو اسم عميل أو رقم شيك أو رقم مستند.
        - البحث ?search= لا يُسرّب وجود البيانات (Search-Oracle Protection).
        - المحاسب المخوّل يرى كامل التفاصيل الحقيقية.
        """
        acc_cli = self._client_for(self.accountant_user)
        auditor_cli = self._client_for(self.auditor_user)

        secret_customer = 'شركة الألماس السرية للتحصيل'
        secret_ref = 'CHQ-SECRET-8899'

        cust = acc_cli.post(
            '/api/accounting/customers/',
            {'name': secret_customer, 'discount_percentage': 0},
            format='json',
        ).data

        # فاتورة بيع 10 * 200 = 2000.00
        acc_cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust['id'],
                'items': [{'model_code': '401', 'quantity_pieces': 10}],
            },
            format='json',
        )

        # دفعة شيك بمبلغ مميز 741.25
        pay = acc_cli.post(
            '/api/accounting/payments/',
            {
                'customer_id': cust['id'],
                'amount': '741.25',
                'payment_method': 'cheque',
                'reference_number': secret_ref,
                'cheque_due_date': '2026-12-20',
            },
            format='json',
        )
        self.assertEqual(pay.status_code, 201)

        # مرتجع 3 قطع بمبلغ 600.00
        ret = acc_cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust['id'],
                'items': [{'model_code': '401', 'quantity_pieces': 3}],
            },
            format='json',
        )
        self.assertEqual(ret.status_code, 201)

        # تأكيد تسجيل السجلات في قاعدة البيانات تحت section='accounting'
        acc_logs = AuditLog.objects.filter(section=ACCOUNTING_AUDIT_SECTION)
        self.assertGreaterEqual(acc_logs.count(), 4)

        # 1. المراجع غير المخول للحسابات: Zero Client-Side Leakage
        auditor_res = auditor_cli.get('/api/audit-logs/?page_size=100')
        self.assertEqual(auditor_res.status_code, 200)
        auditor_rows = auditor_res.data['results']
        acc_auditor_rows = [r for r in auditor_rows if r['section'] == ACCOUNTING_AUDIT_SECTION]
        self.assertGreaterEqual(len(acc_auditor_rows), 4)

        raw_auditor_json = json.dumps(auditor_rows, ensure_ascii=False)
        for secret in (secret_customer, secret_ref, '741.25', '5001', '2001', '600.00'):
            self.assertNotIn(
                secret,
                raw_auditor_json,
                f'تسربت معلومة حسابات سرية ({secret}) إلى مستخدم غير مخوّل!',
            )

        for row in acc_auditor_rows:
            self.assertEqual(row['targetName'], '***')
            self.assertEqual(row['details'], ACCOUNTING_AUDIT_MASKED_MESSAGE)
            for ch in row.get('changes') or []:
                self.assertEqual(ch['old'], '***')
                self.assertEqual(ch['new'], '***')

        # 2. Search-Oracle Protection على ?search=
        for query in (secret_customer, secret_ref, '741.25', '5001', '2001'):
            search_res = auditor_cli.get(f'/api/audit-logs/?search={query}')
            self.assertEqual(search_res.status_code, 200)
            self.assertEqual(
                len(search_res.data['results']),
                0,
                f'ثغرة Search-Oracle: البحث عن ({query}) كشف سجلات حسابات لغير المخوّل!',
            )

        # 3. المحاسب المخوّل يرى كامل التفاصيل الحقيقية
        acc_res = acc_cli.get('/api/audit-logs/?page_size=100')
        self.assertEqual(acc_res.status_code, 200)
        raw_acc_json = json.dumps(acc_res.data['results'], ensure_ascii=False)
        self.assertIn(secret_customer, raw_acc_json)
        self.assertIn('741.25', raw_acc_json)
        self.assertIn(secret_ref, raw_acc_json)
        self.assertIn('5001', raw_acc_json)
        self.assertIn('2001', raw_acc_json)

    def test_cancel_invoice_blocked_by_active_sales_return_and_single_cheque_links_to_portfolio(self):
        """
        1) منع إلغاء فاتورة مبيعات لوجود فاتورة مرتجع فعّالة معتمدة على كمياتها حتى يُلغى المرتجع أولاً.
        2) تسجيل دفعة فردية بطريقة `cheque` يربطها تلقائياً بمحفظة الشيكات (`CustomerCheque`) بدون ازدواج خصم
           ويرفض بيانات الشيك الناقصة (وكذلك في كشف التحصيل الجماعي).
        """
        from .models_accounting import CustomerCheque

        cli = self._client_for(self.accountant_user)
        cust = cli.post(
            '/api/accounting/customers/',
            {'name': 'عميل حراسة الإلغاء والشيك الفردي', 'discount_percentage': '0'},
            format='json',
        ).data

        # 1) إنشاء فاتورة بيع بـ 10 قطع من الموديل 401 ثم مرتجع 4 قطع
        inv_res = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust['id'],
                'items': [{'model_code': '401', 'quantity_pieces': 10}],
            },
            format='json',
        )
        self.assertEqual(inv_res.status_code, 201, inv_res.data)
        inv_id = inv_res.data['id']

        ret_res = cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': cust['id'],
                'items': [{'model_code': '401', 'quantity_pieces': 4}],
                'reason': 'فحص حراسة الإلغاء',
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, 201, ret_res.data)
        ret_id = ret_res.data['id']

        # محاولة إلغاء الفاتورة أثناء وجود المرتجع الفعّال -> 400
        blocked_cancel = cli.post(
            f'/api/accounting/invoices/{inv_id}/cancel/',
            {'cancel_reason': 'محاولة إلغاء مرفوضة'},
            format='json',
        )
        self.assertEqual(blocked_cancel.status_code, 400)
        self.assertIn('فواتير مرتجع فعّالة', blocked_cancel.data['detail'])

        # إلغاء المرتجع أولاً ثم إلغاء الفاتورة -> 200 وعودة المخزون بدقة 100%
        self.assertEqual(
            cli.post(
                f'/api/accounting/returns/{ret_id}/cancel/',
                {'cancel_reason': 'إلغاء المرتجع أولاً'},
                format='json',
            ).status_code,
            200,
        )
        self.assertEqual(
            cli.post(
                f'/api/accounting/invoices/{inv_id}/cancel/',
                {'cancel_reason': 'إلغاء بعد إلغاء المرتجع'},
                format='json',
            ).status_code,
            200,
        )
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 0)

        # 2) دفعة شيك فردية ببيانات ناقصة -> 400 (بدون تاريخ استحقاق أو برقم شيك فارغ أو اسم ساحب فارغ)
        for bad_payload in (
            {
                'customer_id': cust['id'],
                'amount': '500.00',
                'payment_method': 'cheque',
                'drawer_name': 'ساحب 1',
                'cheque_number': 'CHQ-SINGLE-1',
            },
            {
                'customer_id': cust['id'],
                'amount': '500.00',
                'payment_method': 'cheque',
                'drawer_name': '',
                'cheque_number': 'CHQ-SINGLE-2',
                'due_date': '2027-01-15',
            },
            {
                'customer_id': cust['id'],
                'amount': '500.00',
                'payment_method': 'cheque',
                'drawer_name': 'ساحب 2',
                'due_date': '2027-01-15',
            },
        ):
            bad_res = cli.post('/api/accounting/payments/', bad_payload, format='json')
            self.assertEqual(bad_res.status_code, 400, bad_payload)

        # دفعة شيك جماعية بدون حقول الشيك -> 400 أيضاً
        bad_batch = cli.post(
            '/api/accounting/payments/batch/',
            {
                'entries': [
                    {
                        'customer_id': cust['id'],
                        'amount': '300.00',
                        'payment_method': 'cheque',
                    }
                ]
            },
            format='json',
        )
        self.assertEqual(bad_batch.status_code, 400)

        # تسجيل دفعة شيك فردية كاملة -> يُنشئ CustomerPayment + CustomerCheque مرتبطاً بالمحفظة
        ok_pay = cli.post(
            '/api/accounting/payments/',
            {
                'customer_id': cust['id'],
                'amount': '650.00',
                'payment_method': 'cheque',
                'drawer_name': 'شركة الوفاء للتوريدات',
                'cheque_number': 'CHQ-99001',
                'bank_name': 'بنك مصر',
                'due_date': '2027-02-01',
                'notes': 'دفعة شيك فردية',
            },
            format='json',
        )
        self.assertEqual(ok_pay.status_code, 201, ok_pay.data)
        self.assertIsNotNone(ok_pay.data.get('cheque_id'))
        self.assertEqual(ok_pay.data.get('cheque_number'), 'CHQ-99001')
        self.assertEqual(ok_pay.data.get('cheque_drawer_name'), 'شركة الوفاء للتوريدات')

        chq = CustomerCheque.objects.filter(cheque_number='CHQ-99001').first()
        self.assertIsNotNone(chq)
        self.assertEqual(chq.status, CustomerCheque.STATUS_IN_PORTFOLIO)
        self.assertEqual(chq.amount, Decimal('650.00'))
        self.assertEqual(chq.linked_payment_id, ok_pay.data['db_id'])
        self.assertEqual(chq.bank_name, 'بنك مصر')

        # التأكد من ظهوره في محفظة الشيكات وعدم وجود خصم مزدوج على العميل
        wallet = cli.get('/api/accounting/cheques/')
        self.assertEqual(wallet.status_code, 200)
        self.assertTrue(any(row['cheque_number'] == 'CHQ-99001' for row in wallet.data))

        stmt = cli.get(f"/api/accounting/customers/{cust['id']}/statement/")
        self.assertEqual(stmt.status_code, 200)
        self.assertEqual(stmt.data['summary']['total_payments'], 650.0)
        self.assertEqual(stmt.data['summary']['current_balance'], -650.0)
