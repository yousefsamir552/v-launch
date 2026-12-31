"""
اختبارات شاملة لنظام محفظة الشيكات الكامل (قسم الحسابات — المرحلة 2 من 4):
- استلام شيك جديد وربطه تلقائياً بالموسم المفتوح الحالي وخصمه فوراً من رصيد العميل عبر CustomerPayment.
- تظهير / خروج الشيك لطرف تاني واختفاؤه الفوري من تنبيهات الاستحقاق.
- تغيير حالة الشيك (إيداع بالبنك / تم التحصيل) واختفاء الشيك المحصّل من تنبيهات الاستحقاق.
- تسجيل الشيك كمرتد بدون إلغاء دفعة العميل أو عكس رصيده، ثم تسجيل التحصيل اليدوي المنفصل.
- الفحص الفوري check-drawer مع التطبيع العربي (الهمزات/التاء المربوطة/المسافات) وتفعيل is_high_risk عند 2+ ارتداد + القائمة اليدوية BadChequeDrawer.
- تخصيص cheque_alert_days_before (1..60) ومنع إنشاء أو تعديل الشيكات داخل موسم مقفل + فحص الصلاحيات وأمان PostgreSQL FOR UPDATE.
"""
from datetime import date, timedelta
from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AccountingSeason,
    BadChequeDrawer,
    Customer,
    CustomerCheque,
    CustomerPayment,
    FactoryBrand,
    FinishedGoodsStock,
    GlobalSettings,
    ModelItem,
    Role,
    SizeDef,
    UserProfile,
)
from .tests_phase1_2_production_auth_and_pg_safety import (
    enforce_postgresql_for_update_rules,
)


class AccountingChequesTests(TestCase):
    def setUp(self):
        self.size_def = SizeDef.objects.create(name='مقاسات شيكات', values='2, 4, 6')
        self.factory = FactoryBrand.objects.create(name='مصنع الشيكات')

        self.acc_role = Role.objects.create(
            name='محاسب محفظة الشيكات',
            permissions_json={
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
                'view_audit_logs': True,
            },
        )
        self.acc_user = UserProfile.objects.create(
            username='cheques_acc',
            real_name='طارق مسؤول الشيكات',
            role=self.acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.no_acc_role = Role.objects.create(
            name='مستخدم بدون حسابات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': False,
            },
        )
        self.no_acc_user = UserProfile.objects.create(
            username='cheques_denied',
            real_name='مستخدم عادي',
            role=self.no_acc_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        self.client_acc = APIClient()
        self.client_acc.credentials(HTTP_AUTHORIZATION=f'Bearer {self.acc_user.auth_token}')

        self.client_denied = APIClient()
        self.client_denied.credentials(HTTP_AUTHORIZATION=f'Bearer {self.no_acc_user.auth_token}')

        self.season_open = AccountingSeason.objects.create(
            name='موسم شتاء 2026 المفتوح',
            start_date=date.today() - timedelta(days=30),
            status=AccountingSeason.STATUS_OPEN,
            is_current=True,
            created_by=self.acc_user,
        )

        self.model_item = ModelItem.objects.create(
            model_code='CHQ-101',
            model_type='أطفال شتوي',
            factory=self.factory,
            size_category_id=self.size_def.client_id,
            status='مخزن الإنتاج التام',
        )
        self.stock = FinishedGoodsStock.objects.create(
            model=self.model_item,
            description='طقم شتوي CHQ-101',
            total_received_pieces=200,
            total_sold_pieces=0,
            unit_price=Decimal('1000.00'),
        )

        self.customer = Customer.objects.create(
            name='شركة النور للتجارة',
            discount_percentage=Decimal('0.00'),
            phone='01012345678',
            created_by=self.acc_user,
        )

        # إنشاء فاتورة بمبلغ 100,000 ج.م على العميل لقياس أثر خصم الشيكات بدقة
        inv_res = self.client_acc.post(
            '/api/accounting/invoices/',
            {
                'customer_id': self.customer.client_id,
                'factory_id': self.factory.client_id,
                'invoice_date': date.today().isoformat(),
                'items': [
                    {
                        'model_id': self.model_item.client_id,
                        'quantity_pieces': 100,
                        'unit_price': '1000.00',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(inv_res.status_code, 201, inv_res.data)

    def _get_customer_balance(self, customer=None) -> Decimal:
        target = customer or self.customer
        res = self.client_acc.get(
            f'/api/accounting/customers/{target.client_id}/statement/?season_id={self.season_open.client_id}'
        )
        self.assertEqual(res.status_code, 200)
        return Decimal(str(res.data['summary']['current_balance']))

    def test_receive_cheque_auto_deducts_customer_balance_via_payment(self):
        """استلام شيك جديد يخصم المبلغ فوراً من رصيد العميل عبر CustomerPayment مرتبط."""
        self.assertEqual(self._get_customer_balance(), Decimal('100000.0'))

        due = (date.today() + timedelta(days=3)).isoformat()
        with enforce_postgresql_for_update_rules():
            res = self.client_acc.post(
                '/api/accounting/cheques/',
                {
                    'received_from_customer_id': self.customer.client_id,
                    'drawer_name': 'أحمد محمود الساحب',
                    'cheque_number': '998877',
                    'bank_name': 'البنك الأهلي المصري',
                    'amount': '25000.00',
                    'received_date': date.today().isoformat(),
                    'due_date': due,
                    'image_url': '/media/cheques/2026/12/sample.jpg',
                    'notes': 'دفعة تحت الحساب',
                },
                format='json',
            )
        self.assertEqual(res.status_code, 201, res.data)
        data = res.data
        self.assertEqual(data['status'], CustomerCheque.STATUS_IN_PORTFOLIO)
        self.assertEqual(data['season_id'], self.season_open.client_id)
        self.assertEqual(data['cheque_number'], '998877')
        self.assertTrue(data['linked_payment_id'])
        self.assertGreaterEqual(data['linked_payment_number'], 5001)
        self.assertTrue(data['is_due_soon'])

        cheque = CustomerCheque.objects.select_related('linked_payment').get(client_id=data['id'])
        self.assertIsNotNone(cheque.linked_payment)
        self.assertEqual(cheque.linked_payment.payment_method, CustomerPayment.METHOD_CHEQUE)
        self.assertEqual(cheque.linked_payment.reference_number, '998877')
        self.assertEqual(cheque.linked_payment.amount, Decimal('25000.00'))
        self.assertEqual(cheque.linked_payment.status, CustomerPayment.STATUS_ACTIVE)

        # رصيد العميل انخفض فوراً من 100,000 إلى 75,000
        self.assertEqual(self._get_customer_balance(), Decimal('75000.0'))

    def test_endorse_and_collect_remove_cheque_from_due_alerts(self):
        """تظهير الشيك لطرف تاني أو تحصيله يخفيه فوراً من تنبيهات الاستحقاق."""
        due_soon = (date.today() + timedelta(days=2)).isoformat()
        c1 = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'محمود عبد الله',
                'cheque_number': '111001',
                'bank_name': 'CIB',
                'amount': '10000.00',
                'due_date': due_soon,
            },
            format='json',
        ).data
        c2 = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'سمير فتحي',
                'cheque_number': '111002',
                'bank_name': 'بنك مصر',
                'amount': '15000.00',
                'due_date': due_soon,
            },
            format='json',
        ).data

        # الشيكان يظهران في تنبيهات الاستحقاق قبل التظهير/التحصيل
        alerts_before = self.client_acc.get('/api/accounting/cheques/alert-settings/').data
        self.assertEqual(alerts_before['due_soon_count'], 2)

        due_list_before = self.client_acc.get('/api/accounting/cheques/?due_soon=1').data
        self.assertEqual(len(due_list_before), 2)

        # تظهير الشيك الأول لطرف تاني
        with enforce_postgresql_for_update_rules():
            end_res = self.client_acc.post(
                f"/api/accounting/cheques/{c1['id']}/endorse/",
                {
                    'endorsed_to_name': 'شركة النسيج الحديثة (مورد قماش)',
                    'endorsed_date': date.today().isoformat(),
                    'endorsed_notes': 'سداد جزء من حساب القماش',
                },
                format='json',
            )
        self.assertEqual(end_res.status_code, 200, end_res.data)
        self.assertEqual(end_res.data['status'], CustomerCheque.STATUS_ENDORSED)
        self.assertEqual(end_res.data['endorsed_to_name'], 'شركة النسيج الحديثة (مورد قماش)')
        self.assertFalse(end_res.data['is_due_soon'])

        # اختفى الشيك الأول من التنبيهات وتبقّى الشيك الثاني فقط
        alerts_mid = self.client_acc.get('/api/accounting/cheques/alert-settings/').data
        self.assertEqual(alerts_mid['due_soon_count'], 1)
        self.assertEqual(alerts_mid['cheques'][0]['id'], c2['id'])

        # إيداع الشيك الثاني بالبنك (يبقى في التنبيهات) ثم تحصيله (يختفي من التنبيهات)
        dep_res = self.client_acc.post(
            f"/api/accounting/cheques/{c2['id']}/status/",
            {'status': 'deposited'},
            format='json',
        )
        self.assertEqual(dep_res.status_code, 200)
        self.assertEqual(
            self.client_acc.get('/api/accounting/cheques/alert-settings/').data['due_soon_count'],
            1,
        )

        col_res = self.client_acc.post(
            f"/api/accounting/cheques/{c2['id']}/status/",
            {'status': 'collected'},
            format='json',
        )
        self.assertEqual(col_res.status_code, 200)
        self.assertEqual(col_res.data['status'], CustomerCheque.STATUS_COLLECTED)
        self.assertEqual(
            self.client_acc.get('/api/accounting/cheques/alert-settings/').data['due_soon_count'],
            0,
        )

    def test_mark_bounced_preserves_customer_payment_and_supports_manual_collection(self):
        """
        قاعدة محاسبية حاسمة:
        تسجيل الشيك كمرتد لا يُلغي linked_payment ولا يعكس رصيد العميل أبداً،
        وينقله لمتابعة التحصيل اليدوي المنفصلة.
        """
        res = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'خالد مصطفى',
                'cheque_number': '554433',
                'bank_name': 'QNB',
                'amount': '30000.00',
                'due_date': (date.today() + timedelta(days=1)).isoformat(),
            },
            format='json',
        )
        self.assertEqual(res.status_code, 201)
        chq_id = res.data['id']
        linked_pay_id = res.data['linked_payment_id']

        # رصيد العميل بعد استلام الشيك: 100,000 - 30,000 = 70,000
        self.assertEqual(self._get_customer_balance(), Decimal('70000.0'))

        # تسجيل الشيك كمرتد
        with enforce_postgresql_for_update_rules():
            bounce_res = self.client_acc.post(
                f'/api/accounting/cheques/{chq_id}/mark-bounced/',
                {
                    'bounced_date': date.today().isoformat(),
                    'bounce_reason': 'عدم كفاية الرصيد',
                },
                format='json',
            )
        self.assertEqual(bounce_res.status_code, 200, bounce_res.data)
        self.assertEqual(bounce_res.data['status'], CustomerCheque.STATUS_BOUNCED)
        self.assertEqual(
            bounce_res.data['manual_collection_status'],
            CustomerCheque.MANUAL_STATUS_PENDING,
        )
        self.assertEqual(bounce_res.data['bounce_reason'], 'عدم كفاية الرصيد')

        # التأكد أن دفعة العميل ما زالت فعّالة ولم تُلغَ وأن رصيد العميل لم يتغير (70,000 كما هو!)
        payment = CustomerPayment.objects.get(client_id=linked_pay_id)
        self.assertEqual(payment.status, CustomerPayment.STATUS_ACTIVE)
        self.assertEqual(self._get_customer_balance(), Decimal('70000.0'))

        # الشيك المرتد يختفي من تنبيهات الاستحقاق
        self.assertEqual(
            self.client_acc.get('/api/accounting/cheques/alert-settings/').data['due_soon_count'],
            0,
        )

        # تسجيل التحصيل اليدوي للشيك المرتد (جزء ثم إغلاق كامل) بدون التأثير على رصيد العميل
        manual_res = self.client_acc.post(
            f'/api/accounting/cheques/{chq_id}/manual-collection/',
            {
                'manual_collection_status': 'collected_manually',
                'manual_collected_amount': '30000.00',
                'manual_collected_date': date.today().isoformat(),
                'manual_collection_notes': 'تم التحصيل نقداً يدوياً بالكامل',
            },
            format='json',
        )
        self.assertEqual(manual_res.status_code, 200, manual_res.data)
        self.assertEqual(
            manual_res.data['manual_collection_status'],
            CustomerCheque.MANUAL_STATUS_COLLECTED,
        )
        self.assertEqual(manual_res.data['manual_collected_amount'], 30000.0)
        self.assertEqual(manual_res.data['manual_remaining_amount'], 0.0)
        self.assertEqual(self._get_customer_balance(), Decimal('70000.0'))

    def test_check_drawer_arabic_normalization_high_risk_and_manual_bad_drawers(self):
        """
        كشف check-drawer التلقائي لصاحب الشيك بعد ارتداد شيكين (is_high_risk=True)
        مع توحيد الهمزات والتاء المربوطة والمسافات + القائمة التحذيرية اليدوية BadChequeDrawer.
        """
        # شيك 1 باسم بهمزة ومسافات إضافية
        c1 = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'أحمد   الشركة  المتحدة',
                'cheque_number': '7001',
                'amount': '20000.00',
                'due_date': date.today().isoformat(),
            },
            format='json',
        ).data
        self.client_acc.post(
            f"/api/accounting/cheques/{c1['id']}/mark-bounced/",
            {'bounce_reason': 'رصيد غير كافٍ'},
            format='json',
        )

        # فحص الاسم بكتابة مختلفة (بدون همزة وبهاء بدل التاء المربوطة)
        chk1 = self.client_acc.get(
            '/api/accounting/cheques/check-drawer/',
            {'name': 'احمد الشركه المتحده'},
        )
        self.assertEqual(chk1.status_code, 200)
        self.assertEqual(chk1.data['bounced_count'], 1)
        self.assertEqual(chk1.data['bounced_total_amount'], 20000.0)
        self.assertTrue(chk1.data['has_warning'])
        self.assertFalse(chk1.data['is_high_risk'])

        # شيك 2 لنفس الساحب يرتد -> يصبح is_high_risk=True تلقائياً
        c2 = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'إحمد الشركه المتحدة',
                'cheque_number': '7002',
                'amount': '25000.00',
                'due_date': date.today().isoformat(),
            },
            format='json',
        ).data
        self.client_acc.post(
            f"/api/accounting/cheques/{c2['id']}/mark-bounced/",
            {'bounce_reason': 'حساب مغلق'},
            format='json',
        )

        chk2 = self.client_acc.get(
            '/api/accounting/cheques/check-drawer/',
            {'name': 'احمد الشركة المتحدة'},
        ).data
        self.assertEqual(chk2['bounced_count'], 2)
        self.assertEqual(chk2['bounced_total_amount'], 45000.0)
        self.assertTrue(chk2['has_warning'])
        self.assertTrue(chk2['is_high_risk'])

        # إضافة اسم يدوي إلى BadChequeDrawer
        add_bad = self.client_acc.post(
            '/api/accounting/cheques/bad-drawers/',
            {
                'drawer_name': 'إبراهيم المتعثر',
                'risk_note': 'تاريخ شيكات مرتدة معروف في السوق',
            },
            format='json',
        )
        self.assertEqual(add_bad.status_code, 201, add_bad.data)
        bad_id = add_bad.data['id']

        # check-drawer يكشف الاسم اليدوي فوراً كـ high_risk
        chk_manual = self.client_acc.get(
            '/api/accounting/cheques/check-drawer/',
            {'name': 'ابراهيم المتعثر'},
        ).data
        self.assertEqual(chk_manual['bounced_count'], 0)
        self.assertTrue(chk_manual['has_warning'])
        self.assertTrue(chk_manual['is_high_risk'])
        self.assertIsNotNone(chk_manual['manual_warning'])
        self.assertEqual(
            chk_manual['manual_warning']['risk_note'],
            'تاريخ شيكات مرتدة معروف في السوق',
        )

        # قائمة bad-drawers تجمع التلقائي + اليدوي
        bad_list = self.client_acc.get('/api/accounting/cheques/bad-drawers/').data
        self.assertEqual(len(bad_list), 2)

        # إزالة الاسم اليدوي
        del_res = self.client_acc.delete(f'/api/accounting/cheques/bad-drawers/{bad_id}/')
        self.assertEqual(del_res.status_code, 200)
        self.assertFalse(BadChequeDrawer.objects.filter(client_id=bad_id).exists())

        chk_after_del = self.client_acc.get(
            '/api/accounting/cheques/check-drawer/',
            {'name': 'ابراهيم المتعثر'},
        ).data
        self.assertFalse(chk_after_del['has_warning'])
        self.assertFalse(chk_after_del['is_high_risk'])

    def test_custom_alert_days_and_closed_season_blocking_and_permissions(self):
        """
        تخصيص cheque_alert_days_before (1..60)، منع إنشاء/تعديل شيك في موسم مقفل، ومنع غير المصرح لهم.
        """
        # شيك يستحق بعد 8 أيام (خارج النافذة الافتراضية 5 أيام)
        due_8 = (date.today() + timedelta(days=8)).isoformat()
        created = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'drawer_name': 'سعيد علي',
                'cheque_number': '8008',
                'amount': '12000.00',
                'due_date': due_8,
            },
            format='json',
        )
        self.assertEqual(created.status_code, 201)
        chq_id = created.data['id']

        # افتراضياً 5 أيام -> لا يظهر في التنبيهات
        st_default = self.client_acc.get('/api/accounting/cheques/alert-settings/').data
        self.assertEqual(st_default['cheque_alert_days_before'], 5)
        self.assertEqual(st_default['due_soon_count'], 0)

        # رفض قيم خارج 1..60
        self.assertEqual(
            self.client_acc.patch(
                '/api/accounting/cheques/alert-settings/',
                {'cheque_alert_days_before': 0},
                format='json',
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client_acc.patch(
                '/api/accounting/cheques/alert-settings/',
                {'cheque_alert_days_before': 65},
                format='json',
            ).status_code,
            400,
        )

        # تحديث إلى 10 أيام -> يظهر الشيك فوراً في التنبيهات
        st_10 = self.client_acc.patch(
            '/api/accounting/cheques/alert-settings/',
            {'cheque_alert_days_before': 10},
            format='json',
        )
        self.assertEqual(st_10.status_code, 200)
        self.assertEqual(st_10.data['cheque_alert_days_before'], 10)
        self.assertEqual(st_10.data['due_soon_count'], 1)
        self.assertEqual(GlobalSettings.get_solo().cheque_alert_days_before, 10)

        # موسم مقفل -> يمنع إنشاء شيك فيه ويمنع تعديل أو تظهير أو ارتداد شيك داخله
        closed_season = AccountingSeason.objects.create(
            name='موسم قديم مقفل',
            start_date=date.today() - timedelta(days=120),
            end_date=date.today() - timedelta(days=40),
            status=AccountingSeason.STATUS_CLOSED,
            is_current=False,
        )
        blocked_create = self.client_acc.post(
            '/api/accounting/cheques/',
            {
                'received_from_customer_id': self.customer.client_id,
                'season_id': closed_season.client_id,
                'drawer_name': 'ساحب مقفل',
                'cheque_number': '9999',
                'amount': '5000.00',
                'due_date': date.today().isoformat(),
            },
            format='json',
        )
        self.assertEqual(blocked_create.status_code, 400)
        self.assertIn('مُقفل', str(blocked_create.data.get('detail', '')))

        # قفل الموسم المفتوح:
        # - يمنع تعديل بيانات الشيك الأساسية (PATCH -> 400)
        # - يُسمح بتحديث حالة الشيك البنكية (تظهير/تغيير حالة/ارتداد/تحصيل يدوي) لأنها لا تعدّل رصيد العميل أو أرقام الموسم المقفل
        balance_before_closed_ops = self._get_customer_balance()
        self.season_open.status = AccountingSeason.STATUS_CLOSED
        self.season_open.save()

        self.assertEqual(
            self.client_acc.patch(
                f'/api/accounting/cheques/{chq_id}/',
                {'notes': 'تعديل غير مسموح'},
                format='json',
            ).status_code,
            400,
        )
        with enforce_postgresql_for_update_rules():
            endorse_res = self.client_acc.post(
                f'/api/accounting/cheques/{chq_id}/endorse/',
                {'endorsed_to_name': 'طرف تاني بعد قفل الموسم'},
                format='json',
            )
            self.assertEqual(endorse_res.status_code, 200, endorse_res.data)
            self.assertEqual(endorse_res.data['status'], CustomerCheque.STATUS_ENDORSED)

            back_res = self.client_acc.post(
                f'/api/accounting/cheques/{chq_id}/status/',
                {'status': CustomerCheque.STATUS_IN_PORTFOLIO},
                format='json',
            )
            self.assertEqual(back_res.status_code, 200, back_res.data)
            self.assertEqual(back_res.data['status'], CustomerCheque.STATUS_IN_PORTFOLIO)

            bounce_res = self.client_acc.post(
                f'/api/accounting/cheques/{chq_id}/mark-bounced/',
                {'bounce_reason': 'ارتداد بعد قفل الموسم'},
                format='json',
            )
            self.assertEqual(bounce_res.status_code, 200, bounce_res.data)
            self.assertEqual(bounce_res.data['status'], CustomerCheque.STATUS_BOUNCED)

            manual_res = self.client_acc.post(
                f'/api/accounting/cheques/{chq_id}/manual-collection/',
                {'manual_collected_amount': '5000.00', 'manual_collection_notes': 'تحصيل جزئي'},
                format='json',
            )
            self.assertEqual(manual_res.status_code, 200, manual_res.data)

        # رصيد العميل في الموسم المقفل لم يتغير نهائياً
        self.assertEqual(self._get_customer_balance(), balance_before_closed_ops)

        # مستخدم بدون صلاحية الحسابات يُرفض بـ 403
        self.assertEqual(self.client_denied.get('/api/accounting/cheques/').status_code, 403)
        self.assertEqual(
            self.client_denied.get('/api/accounting/cheques/alert-settings/').status_code,
            403,
        )

    def test_payment_cancel_linked_cheque_lifecycle_and_state_guards(self):
        """
        التحقق من:
        - إلغاء دفعة مرتبطة بشيك في الحافظة أو مودَع بالبنك يحوّل الشيك تلقائياً إلى 'cancelled' ويحذفه من التنبيهات.
        - منع إلغاء دفعة مرتبطة بشيك محصّل أو مظهّر أو مرتد (400).
        - منع تعديل/تحويل شيك ملغى، منع ارتداد شيك محصّل، مسح بيانات التظهير عند الإرجاع للحافظة،
          ومنع تسجيل تحصيل يدوي أكبر من مبلغ الشيك.
        """
        def _receive(num: str, amt: str = '10000.00'):
            res = self.client_acc.post(
                '/api/accounting/cheques/',
                {
                    'received_from_customer_id': self.customer.client_id,
                    'drawer_name': f'ساحب {num}',
                    'cheque_number': num,
                    'amount': amt,
                    'due_date': (date.today() + timedelta(days=2)).isoformat(),
                },
                format='json',
            )
            self.assertEqual(res.status_code, 201, res.data)
            return res.data

        # 1) شيك في الحافظة -> إلغاء الدفعة المرتبطة يحوّله إلى cancelled ويعيد رصيد العميل
        chq1 = _receive('C-PORT-1', '10000.00')
        self.assertEqual(self._get_customer_balance(), Decimal('90000.0'))
        with enforce_postgresql_for_update_rules():
            cancel_res = self.client_acc.post(
                f"/api/accounting/payments/{chq1['linked_payment_id']}/cancel/",
                {'cancel_reason': 'تراجع عن الشيك'},
                format='json',
            )
        self.assertEqual(cancel_res.status_code, 200, cancel_res.data)
        self.assertEqual(self._get_customer_balance(), Decimal('100000.0'))
        chq1_obj = CustomerCheque.objects.get(client_id=chq1['id'])
        self.assertEqual(chq1_obj.status, CustomerCheque.STATUS_CANCELLED)

        # الشيك الملغى لا يظهر في تنبيهات الاستحقاق ويُمنع تعديله أو تغيير حالته
        alerts = self.client_acc.get('/api/accounting/cheques/alert-settings/').data
        self.assertEqual(alerts['due_soon_count'], 0)
        self.assertEqual(
            self.client_acc.patch(
                f"/api/accounting/cheques/{chq1['id']}/", {'notes': 'محاولة'}, format='json'
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq1['id']}/status/",
                {'status': CustomerCheque.STATUS_DEPOSITED},
                format='json',
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq1['id']}/endorse/",
                {'endorsed_to_name': 'مورد'},
                format='json',
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq1['id']}/mark-bounced/",
                {'bounce_reason': 'سبب'},
                format='json',
            ).status_code,
            400,
        )

        # 2) شيك مودَع بالبنك -> يُسمح بإلغاء الدفعة ويُحوّل الشيك إلى cancelled
        chq2 = _receive('C-DEP-2', '5000.00')
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq2['id']}/status/",
                {'status': CustomerCheque.STATUS_DEPOSITED},
                format='json',
            ).status_code,
            200,
        )
        with enforce_postgresql_for_update_rules():
            self.assertEqual(
                self.client_acc.post(
                    f"/api/accounting/payments/{chq2['linked_payment_id']}/cancel/",
                    {'cancel_reason': 'سحب الشيك قبل التحصيل'},
                    format='json',
                ).status_code,
                200,
            )
        self.assertEqual(
            CustomerCheque.objects.get(client_id=chq2['id']).status,
            CustomerCheque.STATUS_CANCELLED,
        )

        # 3) شيك محصّل -> يمنع إلغاء الدفعة ويمنع تحويله لمرتد
        chq3 = _receive('C-COL-3', '8000.00')
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq3['id']}/status/",
                {'status': CustomerCheque.STATUS_COLLECTED},
                format='json',
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/payments/{chq3['linked_payment_id']}/cancel/",
                {'cancel_reason': 'محاولة إلغاء محصل'},
                format='json',
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq3['id']}/mark-bounced/",
                {'bounce_reason': 'محاولة ارتداد محصل'},
                format='json',
            ).status_code,
            400,
        )

        # 4) شيك مظهّر -> يمنع إلغاء الدفعة، وعند إرجاعه للحافظة تُمسح بيانات التظهير
        chq4 = _receive('C-END-4', '6000.00')
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq4['id']}/endorse/",
                {
                    'endorsed_to_name': 'مورد الأقمشة',
                    'endorsed_date': date.today().isoformat(),
                    'endorsed_notes': 'دفعة قماش',
                },
                format='json',
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/payments/{chq4['linked_payment_id']}/cancel/",
                {'cancel_reason': 'محاولة إلغاء مظهر'},
                format='json',
            ).status_code,
            400,
        )
        back_res = self.client_acc.post(
            f"/api/accounting/cheques/{chq4['id']}/status/",
            {'status': CustomerCheque.STATUS_IN_PORTFOLIO},
            format='json',
        )
        self.assertEqual(back_res.status_code, 200)
        chq4_obj = CustomerCheque.objects.get(client_id=chq4['id'])
        self.assertEqual(chq4_obj.endorsed_to_name, '')
        self.assertIsNone(chq4_obj.endorsed_date)
        self.assertEqual(chq4_obj.endorsed_notes, '')

        # 5) شيك مرتد -> يمنع إلغاء الدفعة ويمنع تحصيل يدوي أكبر من مبلغ الشيك
        chq5 = _receive('C-BNC-5', '7000.00')
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/cheques/{chq5['id']}/mark-bounced/",
                {'bounce_reason': 'بدون رصيد'},
                format='json',
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client_acc.post(
                f"/api/accounting/payments/{chq5['linked_payment_id']}/cancel/",
                {'cancel_reason': 'محاولة إلغاء مرتد'},
                format='json',
            ).status_code,
            400,
        )
        over_manual = self.client_acc.post(
            f"/api/accounting/cheques/{chq5['id']}/manual-collection/",
            {'manual_collected_amount': '7500.00'},
            format='json',
        )
        self.assertEqual(over_manual.status_code, 400)

    def test_cheque_admin_permissions_for_alert_settings_and_bad_drawers(self):
        """تعديل إعداد أيام التنبيه وحذف الأسماء من القائمة السوداء مقصوران على إدارة الحسابات العليا."""
        invoice_only_role = Role.objects.create(
            name='موظف فواتير فقط شيكات',
            permissions_json={
                'accounting_customers': False,
                'accounting_invoices': True,
                'accounting_cancel_invoice': False,
            },
        )
        invoice_only_user = UserProfile.objects.create(
            username='cheques_inv_only',
            real_name='موظف فواتير',
            role=invoice_only_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )
        client_inv_only = APIClient()
        client_inv_only.credentials(HTTP_AUTHORIZATION=f'Bearer {invoice_only_user.auth_token}')

        # GET مسموح لموظف الحسابات، وكذلك إضافة اسم جديد للقائمة السوداء
        self.assertEqual(client_inv_only.get('/api/accounting/cheques/alert-settings/').status_code, 200)
        self.assertEqual(client_inv_only.get('/api/accounting/cheques/bad-drawers/').status_code, 200)
        add_bad = client_inv_only.post(
            '/api/accounting/cheques/bad-drawers/',
            {'drawer_name': 'ساحب سيئ اختبار', 'notes': 'تجربة'},
            format='json',
        )
        self.assertEqual(add_bad.status_code, 201, add_bad.data)
        bad_id = add_bad.data['id']

        # PATCH لإعداد التنبيه و DELETE من القائمة السوداء مرفوضان (403) لغير الإدارة العليا
        self.assertEqual(
            client_inv_only.patch(
                '/api/accounting/cheques/alert-settings/',
                {'cheque_alert_days_before': 12},
                format='json',
            ).status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.delete(f'/api/accounting/cheques/bad-drawers/?id={bad_id}').status_code,
            403,
        )
        self.assertEqual(
            client_inv_only.delete(f'/api/accounting/cheques/bad-drawers/{bad_id}/').status_code,
            403,
        )

        # مدير الحسابات (accounting_cancel_invoice=True) ينجح في التعديل والحذف
        self.assertEqual(
            self.client_acc.patch(
                '/api/accounting/cheques/alert-settings/',
                {'cheque_alert_days_before': 12},
                format='json',
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client_acc.delete(f'/api/accounting/cheques/bad-drawers/{bad_id}/').status_code,
            200,
        )
