from decimal import Decimal
import json
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .audit_utils import ACCOUNTING_AUDIT_MASKED_MESSAGE, ACCOUNTING_AUDIT_SECTION
from .models import (
    AuditLog,
    Customer,
    FactoryBrand,
    FinishedGoodsStock,
    Invoice,
    InvoiceItem,
    ModelItem,
    Role,
    SizeDef,
    UserProfile,
)
from .permissions import user_has_accounting_access


class Phase2AccountingAndAuditMaskingTests(TestCase):
    """
    اختبارات المرحلة الثانية الشاملة:
    - حسابات العملاء ونسبة الخصم والترتيب.
    - الفواتير التسلسلية بدءاً من 1001 وخصم مخزن الإنتاج التام ذرياً.
    - دقة حسابات Decimal للخصم والصافي (بخصم وبدون خصم).
    - إلغاء الفاتورة وإرجاع المخزون التام تلقائياً مع الحفاظ على التسلسل.
    - اختبار الأمان الحرج: Server-Side AuditLog Masking (Zero Client-Side Leakage).
    - التحقق الصارم من الصلاحيات المستقلة (403 لغير المخوّلين).
    """

    def setUp(self):
        self.size_def = SizeDef.objects.create(name='أطفال وسط', values='4, 6, 8, 10')
        self.factory = FactoryBrand.objects.create(
            name='مصنع النور للملابس',
            logo_url='https://cdn.example.com/logos/alnoor.png',
        )

        # 1. حساب sudo
        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='المدير المطلق',
            is_sudo=True,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 2. محاسب يملك كل صلاحيات قسم الحسابات + عرض سجل التدقيق (غير sudo لتسجيل AuditLog)
        self.accountant_role = Role.objects.create(
            name='مدير الحسابات',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.accountant_user = UserProfile.objects.create(
            username='accountant_chief',
            real_name='خالد المحاسب',
            role=self.accountant_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 3. موظف فواتير فقط (بدون صلاحية إلغاء الفواتير وبدون صلاحية حسابات العملاء)
        self.cashier_role = Role.objects.create(
            name='موظف فواتير',
            permissions_json={
                'accounting_invoices': True,
                'accounting_customers': False,
                'accounting_cancel_invoice': False,
            },
        )
        self.cashier_user = UserProfile.objects.create(
            username='invoice_clerk',
            real_name='طارق فواتير',
            role=self.cashier_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 4. مراجع سجل تدقيق وإدارة عامة بدون أي صلاحية حسابات
        self.auditor_role = Role.objects.create(
            name='مراجع عام بدون حسابات',
            permissions_json={
                'view_audit_logs': True,
                'manage_permissions': True,
                'accounting_customers': False,
                'accounting_invoices': False,
                'accounting_cancel_invoice': False,
            },
        )
        self.auditor_user = UserProfile.objects.create(
            username='general_auditor',
            real_name='سامي المراجع',
            role=self.auditor_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 5. مستخدم محدود بدون أي صلاحية حسابات أو تدقيق
        self.limited_role = Role.objects.create(
            name='موظف قص',
            permissions_json={'cutting_view': True},
        )
        self.limited_user = UserProfile.objects.create(
            username='cutter_only',
            real_name='عامل القص',
            role=self.limited_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # تجهيز موديلات في مخزن الإنتاج التام
        self.model_a = ModelItem.objects.create(
            model_code='300',
            model_type='أولادي صيفي',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
            design_notes='تيشرت قطن مطبوع',
        )
        self.stock_a = FinishedGoodsStock.objects.create(
            model=self.model_a,
            description='طقم أولادي صيفي 300',
            total_received_pieces=100,
            total_sold_pieces=0,
            unit_price=Decimal('250.00'),
            farsha_number='5',
        )

        self.model_b = ModelItem.objects.create(
            model_code='305',
            model_type='بناتي شتوي',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
            design_notes='سويت شيرت ميلتون',
        )
        self.stock_b = FinishedGoodsStock.objects.create(
            model=self.model_b,
            description='سويت شيرت بناتي 305',
            total_received_pieces=50,
            total_sold_pieces=0,
            unit_price=Decimal('133.33'),
            farsha_number='7',
        )

        self.model_zero_price = ModelItem.objects.create(
            model_code='399',
            model_type='بدون سعر',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
        )
        self.stock_zero_price = FinishedGoodsStock.objects.create(
            model=self.model_zero_price,
            description='موديل بدون سعر',
            total_received_pieces=40,
            total_sold_pieces=0,
            unit_price=Decimal('0.00'),
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return client

    def test_accounting_access_helper_and_permissions_403(self):
        """التحقق من دالة user_has_accounting_access ومنع الوصول 403 لغير المصرح لهم."""
        self.assertTrue(user_has_accounting_access(self.sudo_user))
        self.assertTrue(user_has_accounting_access(self.accountant_user))
        self.assertTrue(user_has_accounting_access(self.cashier_user))
        self.assertFalse(user_has_accounting_access(self.auditor_user))
        self.assertFalse(user_has_accounting_access(self.limited_user))
        self.assertFalse(user_has_accounting_access(None))

        # مستخدم محدود أو مراجع بدون صلاحية حسابات -> 403
        for denied_user in (self.limited_user, self.auditor_user):
            cli = self._client_for(denied_user)
            self.assertEqual(cli.get('/api/accounting/customers/').status_code, 403)
            self.assertEqual(
                cli.post('/api/accounting/customers/', {'name': 'عميل', 'discount_percentage': 0}, format='json').status_code,
                403,
            )
            self.assertEqual(cli.get('/api/accounting/invoices/').status_code, 403)
            self.assertEqual(cli.get('/api/accounting/invoices/next-number/').status_code, 403)
            self.assertEqual(cli.get('/api/accounting/invoices/lookup-model/?code=300').status_code, 403)

        # موظف الفواتير فقط: لا يستطيع دخول حسابات العملاء (403)، ولا إلغاء الفواتير (403)
        cashier_cli = self._client_for(self.cashier_user)
        self.assertEqual(cashier_cli.get('/api/accounting/customers/').status_code, 403)
        self.assertEqual(cashier_cli.get('/api/accounting/invoices/').status_code, 200)
        self.assertEqual(cashier_cli.get('/api/accounting/invoices/next-number/').status_code, 200)

        # إنشاء عميل وفاتورة ثم محاولة إلغائها بموظف الفواتير -> 403
        cust = Customer.objects.create(name='عميل تجريبي', discount_percentage=Decimal('0.00'))
        inv_res = cashier_cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust.client_id,
                'items': [{'model_code': '300', 'quantity_pieces': 2}],
            },
            format='json',
        )
        self.assertEqual(inv_res.status_code, 201)
        inv_id = inv_res.data['id']
        cancel_denied = cashier_cli.post(
            f'/api/accounting/invoices/{inv_id}/cancel/',
            {'cancel_reason': 'محاولة غير مصرح بها'},
            format='json',
        )
        self.assertEqual(cancel_denied.status_code, 403)

    def test_customers_crud_validation_and_sorting(self):
        """إنشاء وتعديل العملاء مع نسبة الخصم والفلترة والترتيب حسب إجمالي الفواتير الفعّالة."""
        cli = self._client_for(self.accountant_user)

        # رفض نسبة خصم خارج النطاق أو اسم فارغ
        bad_name = cli.post(
            '/api/accounting/customers/',
            {'name': '   ', 'discount_percentage': 5},
            format='json',
        )
        self.assertEqual(bad_name.status_code, 400)

        bad_disc = cli.post(
            '/api/accounting/customers/',
            {'name': 'عميل خطأ', 'discount_percentage': 150},
            format='json',
        )
        self.assertEqual(bad_disc.status_code, 400)

        # إنشاء عميل بخصم وعميل بدون خصم
        c1 = cli.post(
            '/api/accounting/customers/',
            {
                'name': 'شركة الوفاء',
                'discount_percentage': 10,
                'phone': '01012345678',
                'address': 'القاهرة - الموسكي',
            },
            format='json',
        )
        self.assertEqual(c1.status_code, 201)
        self.assertEqual(c1.data['discount_percentage'], 10.0)
        self.assertEqual(c1.data['invoices_count'], 0)
        self.assertEqual(c1.data['total_invoiced_amount'], 0.0)

        c2 = cli.post(
            '/api/accounting/customers/',
            {'name': 'معرض النيل', 'discount_percentage': 0},
            format='json',
        )
        self.assertEqual(c2.status_code, 201)

        # تعديل نسبة خصم العميل الأول إلى 15%
        patch_res = cli.patch(
            f"/api/accounting/customers/{c1.data['id']}/",
            {'discount_percentage': 15, 'phone': '01099998888'},
            format='json',
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.data['discount_percentage'], 15.0)
        self.assertEqual(patch_res.data['phone'], '01099998888')

        # إنشاء فاتورة أكبر للعميل الثاني وفاتورة أصغر للأول للتحقق من الترتيب
        cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c1.data['id'],
                'items': [{'model_code': '300', 'quantity_pieces': 4}],  # 1000 - 15% = 850
            },
            format='json',
        )
        cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c2.data['id'],
                'items': [{'model_code': '300', 'quantity_pieces': 10}],  # 2500
            },
            format='json',
        )

        # ترتيب من الأكثر للأقل حسب إجمالي الفواتير
        list_desc = cli.get('/api/accounting/customers/?sort=total_desc')
        self.assertEqual(list_desc.status_code, 200)
        self.assertEqual(list_desc.data[0]['name'], 'معرض النيل')
        self.assertEqual(list_desc.data[0]['total_invoiced_amount'], 2500.0)
        self.assertEqual(list_desc.data[1]['name'], 'شركة الوفاء')
        self.assertEqual(list_desc.data[1]['total_invoiced_amount'], 850.0)

        # فلترة العملاء بخصم فقط
        only_disc = cli.get('/api/accounting/customers/?discount_filter=with_discount')
        self.assertEqual(len(only_disc.data), 1)
        self.assertEqual(only_disc.data[0]['name'], 'شركة الوفاء')

    def test_invoices_sequential_numbering_decimal_math_atomic_stock_and_cancel(self):
        """
        التحقق من:
        - الترقيم التسلسلي 1001 ثم 1002 ثم 1003.
        - دقة Decimal مع الخصم وبدون الخصم.
        - الخصم الذري من FinishedGoodsStock ورفض تجاوز المتاح أو السعر صفر.
        - إلغاء الفاتورة وإرجاع المخزون التام تلقائياً.
        """
        cli = self._client_for(self.accountant_user)

        # معاينة الرقم القادم قبل أي فاتورة = 1001
        next_res = cli.get('/api/accounting/invoices/next-number/')
        self.assertEqual(next_res.status_code, 200)
        self.assertEqual(next_res.data['next_invoice_number'], 1001)

        # اختبار lookup-model لموديل موجود وغير موجود
        look_ok = cli.get('/api/accounting/invoices/lookup-model/?code=300')
        self.assertEqual(look_ok.status_code, 200)
        self.assertEqual(look_ok.data['model_code'], '300')
        self.assertEqual(look_ok.data['available_pieces'], 100)
        self.assertEqual(look_ok.data['unit_price'], 250.0)
        self.assertEqual(look_ok.data['factory_name'], 'مصنع النور للملابس')

        look_404 = cli.get('/api/accounting/invoices/lookup-model/?code=99999')
        self.assertEqual(look_404.status_code, 404)

        cust_disc = Customer.objects.create(
            name='مؤسسة الفجر',
            discount_percentage=Decimal('12.50'),
        )
        cust_plain = Customer.objects.create(
            name='محلات السلام',
            discount_percentage=Decimal('0.00'),
        )

        # 1. رفض فاتورة بموديل سعره 0
        zero_price_res = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust_plain.client_id,
                'items': [{'model_code': '399', 'quantity_pieces': 5}],
            },
            format='json',
        )
        self.assertEqual(zero_price_res.status_code, 400)
        self.assertEqual(Invoice.objects.count(), 0)

        # 2. رفض فاتورة تتجاوز الكمية المتاحة (حتى عبر سطرين مكررين لنفس الموديل)
        over_res = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust_plain.client_id,
                'items': [
                    {'model_code': '300', 'quantity_pieces': 60},
                    {'model_code': '300', 'quantity_pieces': 45},  # مجموع 105 > 100
                ],
            },
            format='json',
        )
        self.assertEqual(over_res.status_code, 400)
        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 0)
        self.assertEqual(self.stock_a.available_pieces, 100)

        # 3. فاتورة #1001 لعميل بخصم 12.5% بدقة Decimal
        # بند 1: 10 × 250.00 = 2500.00
        # بند 2: 3 × 133.33 = 399.99
        # subtotal = 2899.99
        # discount (12.5%) = 2899.99 * 12.5 / 100 = 362.49875 -> 362.50 (ROUND_HALF_UP)
        # total_amount = 2899.99 - 362.50 = 2537.49
        inv1_res = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust_disc.client_id,
                'invoice_date': '2026-11-30',
                'items': [
                    {'model_code': '300', 'quantity_pieces': 10},
                    {'model_code': '305', 'quantity_pieces': 3},
                ],
            },
            format='json',
        )
        self.assertEqual(inv1_res.status_code, 201)
        self.assertEqual(inv1_res.data['invoice_number'], 1001)
        self.assertEqual(inv1_res.data['total_items_count'], 2)
        self.assertEqual(inv1_res.data['total_pieces_count'], 13)
        self.assertEqual(inv1_res.data['factory_name'], 'مصنع النور للملابس')

        inv1 = Invoice.objects.get(invoice_number=1001)
        self.assertEqual(inv1.subtotal, Decimal('2899.99'))
        self.assertEqual(inv1.discount_percentage, Decimal('12.50'))
        self.assertEqual(inv1.discount_amount, Decimal('362.50'))
        self.assertEqual(inv1.total_amount, Decimal('2537.49'))

        # تحقق من خصم المخزن التام ذرياً
        self.stock_a.refresh_from_db()
        self.stock_b.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 10)
        self.assertEqual(self.stock_a.available_pieces, 90)
        self.assertEqual(self.stock_b.total_sold_pieces, 3)
        self.assertEqual(self.stock_b.available_pieces, 47)

        # 4. فاتورة #1002 لعميل بدون خصم (0%)
        inv2_res = cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': cust_plain.client_id,
                'items': [{'model_code': '300', 'quantity_pieces': 20}],
            },
            format='json',
        )
        self.assertEqual(inv2_res.status_code, 201)
        self.assertEqual(inv2_res.data['invoice_number'], 1002)
        inv2 = Invoice.objects.get(invoice_number=1002)
        self.assertEqual(inv2.subtotal, Decimal('5000.00'))
        self.assertEqual(inv2.discount_amount, Decimal('0.00'))
        self.assertEqual(inv2.total_amount, Decimal('5000.00'))

        self.stock_a.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 30)
        self.assertEqual(self.stock_a.available_pieces, 70)

        # 5. إلغاء الفاتورة #1001 وإرجاع الكميات تلقائياً للمخزن التام
        cancel_res = cli.post(
            f"/api/accounting/invoices/{inv1_res.data['id']}/cancel/",
            {'cancel_reason': 'تعديل طلبية العميل'},
            format='json',
        )
        self.assertEqual(cancel_res.status_code, 200)
        self.assertEqual(cancel_res.data['status'], 'cancelled')
        self.assertEqual(cancel_res.data['cancel_reason'], 'تعديل طلبية العميل')

        # الفاتورة بقيت موجودة في القاعدة بحالة cancelled والمخزون عاد كما كان
        inv1.refresh_from_db()
        self.assertEqual(inv1.status, Invoice.STATUS_CANCELLED)
        self.stock_a.refresh_from_db()
        self.stock_b.refresh_from_db()
        self.assertEqual(self.stock_a.total_sold_pieces, 20)
        self.assertEqual(self.stock_a.available_pieces, 80)
        self.assertEqual(self.stock_b.total_sold_pieces, 0)
        self.assertEqual(self.stock_b.available_pieces, 50)

        # رفض إعادة إلغاء فاتورة ملغاة
        cancel_again = cli.post(
            f"/api/accounting/invoices/{inv1_res.data['id']}/cancel/",
            {'cancel_reason': 'تكرار'},
            format='json',
        )
        self.assertEqual(cancel_again.status_code, 400)

        # الفاتورة التالية تأخذ رقم 1003 (حفاظاً على التسلسل)
        next_after = cli.get('/api/accounting/invoices/next-number/')
        self.assertEqual(next_after.data['next_invoice_number'], 1003)

    def test_server_side_audit_log_masking_zero_client_leakage(self):
        """
        اختبار الأمان الحرج (Server-Side AuditLog Masking):
        - مستخدم بدون صلاحية الحسابات (حتى لو يملك view_audit_logs + manage_permissions)
          لا يستقبل أي مبلغ أو اسم عميل أو رقم فاتورة أو نسبة خصم في JSON الخام لـ GET /api/audit-logs/.
        - بينما يرى sudo وصاحب صلاحية الحسابات السجل كاملاً بكامل تفاصيله وأرقامه.
        """
        acc_cli = self._client_for(self.accountant_user)

        secret_customer_name = 'مؤسسة الذهبي السرية'
        secret_phone = '01077665544'

        # 1. عمليات في قسم الحسابات بواسطة المحاسب (غير sudo) لتوليد سجلات AuditLog حقيقية
        c_res = acc_cli.post(
            '/api/accounting/customers/',
            {
                'name': secret_customer_name,
                'discount_percentage': 18.5,
                'phone': secret_phone,
            },
            format='json',
        )
        self.assertEqual(c_res.status_code, 201)

        # 2. إنشاء فاتورة (25 × 250 = 6250، خصم 18.5% = 1156.25، صافي = 5093.75)
        inv_res = acc_cli.post(
            '/api/accounting/invoices/',
            {
                'customer_id': c_res.data['id'],
                'items': [{'model_code': '300', 'quantity_pieces': 25}],
            },
            format='json',
        )
        self.assertEqual(inv_res.status_code, 201)
        inv_number = str(inv_res.data['invoice_number'])  # '1001'

        # 3. إلغاء الفاتورة
        cancel_res = acc_cli.post(
            f"/api/accounting/invoices/{inv_res.data['id']}/cancel/",
            {'cancel_reason': 'سبب سري للغاية 9876'},
            format='json',
        )
        self.assertEqual(cancel_res.status_code, 200)

        # تأكيد وجود سجلات accounting في قاعدة البيانات
        acc_logs_db = AuditLog.objects.filter(section=ACCOUNTING_AUDIT_SECTION)
        self.assertGreaterEqual(acc_logs_db.count(), 3)

        # --- الفحص الأمني للمراجع غير المخوّل (بدون صلاحية الحسابات) ---
        auditor_cli = self._client_for(self.auditor_user)
        auditor_res = auditor_cli.get('/api/audit-logs/?section=accounting')
        self.assertEqual(auditor_res.status_code, 200)

        results = auditor_res.data.get('results', auditor_res.data)
        self.assertGreaterEqual(len(results), 3)

        raw_json = json.dumps(auditor_res.data, ensure_ascii=False)
        # لا يجوز تسريب أي معلومة حساسة في الـ JSON الخام إطلاقاً (Network Tab Zero Leakage)
        forbidden_leaks = [
            secret_customer_name,
            secret_phone,
            inv_number,
            '6250',
            '1156.25',
            '5093.75',
            '18.5',
            '9876',
        ]
        for secret_token in forbidden_leaks:
            self.assertNotIn(
                secret_token,
                raw_json,
                f"تسرب أمني! ظهر النص المحظور ({secret_token}) في استجابة AuditLog لمستخدم بلا صلاحية حسابات.",
            )

        for entry in results:
            self.assertEqual(entry['section'], ACCOUNTING_AUDIT_SECTION)
            self.assertEqual(entry['targetName'], '***')
            self.assertEqual(entry['details'], ACCOUNTING_AUDIT_MASKED_MESSAGE)
            self.assertTrue(entry.get('masked'))
            # يرى من قام بالعملية وتوقيتها فقط
            self.assertEqual(entry['userName'], 'خالد المحاسب')
            self.assertTrue(bool(entry['timestamp']))
            for ch in entry.get('changes', []):
                self.assertEqual(ch.get('old'), '***')
                self.assertEqual(ch.get('new'), '***')
                self.assertEqual(ch.get('field'), '***')

        # حماية ضد التسريب عبر البحث النصي (?search=...)
        oracle_res = auditor_cli.get(f'/api/audit-logs/?search={secret_customer_name}')
        self.assertEqual(oracle_res.status_code, 200)
        oracle_results = oracle_res.data.get('results', oracle_res.data)
        self.assertEqual(len(oracle_results), 0)

        # --- الفحص للمخوّلين (sudo + صاحب صلاحية الحسابات) ---
        for privileged_user in (self.sudo_user, self.accountant_user):
            priv_cli = self._client_for(privileged_user)
            priv_res = priv_cli.get('/api/audit-logs/?section=accounting')
            self.assertEqual(priv_res.status_code, 200)
            priv_json = json.dumps(priv_res.data, ensure_ascii=False)
            self.assertIn(secret_customer_name, priv_json)
            self.assertIn(inv_number, priv_json)
            self.assertIn('5093.75', priv_json)
            self.assertNotIn(ACCOUNTING_AUDIT_MASKED_MESSAGE, priv_json)
