"""
اختبارات شاملة لسلامة نقاط المرحلة 1 و 2 في بيئة الإنتاج (Render + Neon PostgreSQL):
- المصادقة الحقيقية عبر POST /api/auth/login/ لحساب مستخدم عادي + حساب الطوارئ (Sudo).
- حارس PostgreSQL (FOR UPDATE + LEFT OUTER JOIN) الذي يعيد محاكاة خطأ Neon PostgreSQL
  (NotSupportedError: FOR UPDATE cannot be applied to the nullable side of an outer join)
  عند تنفيذ أي استعلام select_for_update على علاقة LEFT OUTER JOIN بدون of=('self',).
- التحقق من نفس الـ payloads التي يرسلها الفرونت إند (DozensView.tsx / client.ts) على:
  1. POST /api/dozens/start/ (بما في ذلك موديل 555 بـ/بدون سجلات فرز بعد المكن وبـ/بدون مصنع)
  2. POST /api/dozens/<id>/record-batch/
  3. POST /api/dozens/<id>/toggle-shelve/
  4. PATCH /api/finished-goods/<id>/
  5. POST /api/accounting/customers/
  6. POST /api/accounting/invoices/ و POST /api/accounting/invoices/<id>/cancel/
- التحقق من أمان _safe_actor_user مع Sudo والمستخدم العادي و django.contrib.auth.models.User و None.
"""
from contextlib import contextmanager
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth.models import User as DjangoAuthUser
from django.db import NotSupportedError, transaction
from django.db.models.sql.compiler import SQLCompiler
from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    Customer,
    DozenProductionLog,
    DozenProductionRun,
    FactoryBrand,
    FinishedGoodsStock,
    Invoice,
    ModelItem,
    ModelTimeline,
    QCRecord,
    Role,
    SizeDef,
    UserProfile,
)
from .views_common import _safe_actor_user, safe_actor_name


@contextmanager
def enforce_postgresql_for_update_rules():
    """
    يحاكي قاعدة PostgreSQL الصارمة على SQLite أثناء الاختبار:
    أي استعلام يفعّل select_for_update() دون of=(...) ويحتوي على LEFT OUTER JOIN
    يرفع NotSupportedError تماماً كما يفعل Neon PostgreSQL في الإنتاج.
    """
    original_as_sql = SQLCompiler.as_sql

    def checked_as_sql(self, *args, **kwargs):
        sql, params = original_as_sql(self, *args, **kwargs)
        if (
            getattr(self.query, 'select_for_update', False)
            and not getattr(self.query, 'select_for_update_of', ())
            and 'LEFT OUTER JOIN' in sql.upper()
        ):
            raise NotSupportedError(
                'FOR UPDATE cannot be applied to the nullable side of an outer join'
            )
        return sql, params

    with patch.object(SQLCompiler, 'as_sql', checked_as_sql):
        yield


class Phase1And2ProductionAuthAndPostgresSafetyTests(TestCase):
    """اختبارات مسار المصادقة الحقيقي (عادي + Sudo) وحماية PostgreSQL لنقاط المرحلة 1 و 2."""

    def setUp(self):
        self.size_def = SizeDef.objects.create(name='أطفال وسط', values='4, 6, 8, 10')
        self.factory = FactoryBrand.objects.create(
            name='مصنع جونيور الرئيسي',
            logo_url='https://cdn.example.com/junior-main.png',
        )

        # 1. حساب الطوارئ Sudo بكلمة مرور حقيقية لتسجيل الدخول عبر /api/auth/login/
        self.sudo_password = 'SudoTestPassword!2026'
        self.sudo_user = UserProfile(
            client_id='user-sudo',
            username='sudo',
            real_name='حساب الطوارئ',
            is_sudo=True,
            is_active=True,
        )
        self.sudo_user.set_password(self.sudo_password)
        self.sudo_user.save()

        # 2. حساب مستخدم عادي بصلاحيات المرحلة 1 و 2 عبر الدور
        self.regular_password = 'RegularUserPass!2026'
        self.regular_role = Role.objects.create(
            name='مشرف إنتاج وحسابات',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
                'edit_header_settings': True,
                'dozens_packing': True,
                'finished_goods_warehouse': True,
                'manage_finished_goods_prices': True,
                'accounting_customers': True,
                'accounting_invoices': True,
                'accounting_cancel_invoice': True,
            },
        )
        self.regular_user = UserProfile(
            username='production_lead',
            real_name='محمود مشرف الإنتاج',
            role=self.regular_role,
            is_active=True,
        )
        self.regular_user.set_password(self.regular_password)
        self.regular_user.save()

    def _login_client(self, username: str, password: str) -> APIClient:
        """يمرّ بمسار المصادقة الحقيقي POST /api/auth/login/ ويستخدم التوكن المرجع."""
        client = APIClient()
        login_res = client.post(
            '/api/auth/login/',
            {'username': username, 'password': password},
            format='json',
        )
        self.assertEqual(
            login_res.status_code,
            200,
            f'فشل تسجيل الدخول الفعلي للمستخدم {username}: {login_res.data}',
        )
        token = login_res.data.get('token')
        self.assertTrue(bool(token), 'لم يرجع /api/auth/login/ رمز مصادقة صالح')
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    def _make_model(
        self,
        code: str,
        *,
        factory=None,
        with_after_sewing_qc: bool = True,
        total_good: int = 120,
    ) -> ModelItem:
        model = ModelItem.objects.create(
            model_code=code,
            model_type='طقم صيفي',
            factory=factory,
            size_category_id=self.size_def.client_id if with_after_sewing_qc else '',
            status='جاهز للدَست',
            target_cut_quantity=total_good,
            total_cut_pieces=total_good,
            garment_composition='single_piece',
            garment_parts=['single'],
            part_stages={'single': 'dest'},
            count_after_sewing=total_good if with_after_sewing_qc else 0,
            design_notes='قطن 100%',
        )
        if with_after_sewing_qc:
            QCRecord.objects.create(
                model=model,
                stage='after_sewing',
                part_type='single',
                color_name='أبيض',
                size='4',
                pieces_cut=total_good,
                counted_pieces=total_good,
                defect_pieces=0,
                checked_by='مراقب الجودة',
            )
        return model

    def test_pg_for_update_guard_catches_nullable_outer_join_bug(self):
        """تأكيد أن حارس PostgreSQL يكشف فعلياً الخطأ القديم (select_for_update + nullable FK)."""
        model = self._make_model('PG-CHECK', factory=None, with_after_sewing_qc=False)
        with enforce_postgresql_for_update_rules():
            with self.assertRaises(NotSupportedError):
                with transaction.atomic():
                    ModelItem.objects.select_for_update().select_related('factory').get(
                        pk=model.pk
                    )

    def test_safe_actor_user_helper_handles_all_user_types(self):
        """التحقق من أمان _safe_actor_user مع UserProfile و Sudo و Django Auth User و None."""
        django_user = DjangoAuthUser.objects.create_user(
            username='django_admin_user', password='secret'
        )
        unsaved_profile = UserProfile(username='unsaved_tmp', real_name='مؤقت')

        self.assertEqual(
            _safe_actor_user(SimpleNamespace(user_profile=self.regular_user)),
            self.regular_user,
        )
        self.assertEqual(
            _safe_actor_user(SimpleNamespace(user_profile=self.sudo_user)),
            self.sudo_user,
        )
        self.assertIsNone(_safe_actor_user(SimpleNamespace(user_profile=django_user)))
        self.assertIsNone(_safe_actor_user(SimpleNamespace(user_profile=unsaved_profile)))
        self.assertIsNone(_safe_actor_user(SimpleNamespace(user_profile=None, headers={})))

        self.assertEqual(safe_actor_name(self.regular_user), 'محمود مشرف الإنتاج')
        self.assertEqual(safe_actor_name(None, fallback='مسؤول الدست'), 'مسؤول الدست')

    def _run_full_phase1_and_phase2_flow_for(
        self,
        *,
        actor_label: str,
        client: APIClient,
        expected_actor: UserProfile,
        model_code: str,
        with_after_sewing_qc: bool,
        factory,
        send_numeric_pk: bool = False,
    ):
        """
        ينفّذ كامل رحلة المرحلة 1 و 2 بنفس الـ payloads التي يرسلها الفرونت إند
        تحت حارس PostgreSQL الصارم ويتحقق من عدم حدوث أي 500.
        """
        model = self._make_model(
            model_code,
            factory=factory,
            with_after_sewing_qc=with_after_sewing_qc,
            total_good=144,
        )

        with enforce_postgresql_for_update_rules():
            # 0. GET /api/dozens/ — كما يفتحه DozensView.tsx
            dash_res = client.get('/api/dozens/')
            self.assertEqual(dash_res.status_code, 200, f'[{actor_label}] GET /api/dozens/ failed')
            ready_entry = next(
                (item for item in dash_res.data['ready'] if item['model_code'] == model_code),
                None,
            )
            self.assertIsNotNone(ready_entry, f'[{actor_label}] model {model_code} not in ready list')

            # 1. POST /api/dozens/start/ — نفس payload الفرونت إند ({ model_id })
            start_model_id = model.pk if send_numeric_pk else ready_entry['model_id']
            start_res = client.post(
                '/api/dozens/start/',
                {'model_id': start_model_id},
                format='json',
            )
            self.assertEqual(
                start_res.status_code,
                201,
                f'[{actor_label}] POST /api/dozens/start/ failed: {start_res.status_code} {start_res.data}',
            )
            run_id = start_res.data['id']
            run_obj = DozenProductionRun.objects.get(model=model)
            self.assertEqual(run_obj.started_by_id, expected_actor.pk)
            self.assertTrue(ModelTimeline.objects.filter(model=model, stage='قسم الدَست').exists())

            # 2. POST /api/dozens/<id>/record-batch/ — نفس payload DozensView.tsx
            batch_res = client.post(
                f'/api/dozens/{run_id}/record-batch/',
                {'dozens_count': 5, 'extra_pieces': 4, 'notes': f'دفعة {actor_label}'},
                format='json',
            )
            self.assertEqual(
                batch_res.status_code,
                201,
                f'[{actor_label}] POST record-batch failed: {batch_res.status_code} {batch_res.data}',
            )
            self.assertEqual(batch_res.data['completed_pieces'], 64)
            log_obj = DozenProductionLog.objects.filter(run=run_obj).first()
            self.assertIsNotNone(log_obj)
            self.assertEqual(log_obj.recorded_by_id, expected_actor.pk)

            # 3. POST /api/dozens/<id>/toggle-shelve/ — تنزيل مؤقت ثم إعادة تشغيل
            shelve_on = client.post(
                f'/api/dozens/{run_id}/toggle-shelve/',
                {'shelved': True, 'note': 'عجز مؤقت للفحص'},
                format='json',
            )
            self.assertEqual(
                shelve_on.status_code,
                200,
                f'[{actor_label}] toggle-shelve(True) failed: {shelve_on.data}',
            )
            self.assertTrue(shelve_on.data['is_temporarily_shelved'])

            shelve_off = client.post(
                f'/api/dozens/{run_id}/toggle-shelve/',
                {'shelved': False},
                format='json',
            )
            self.assertEqual(
                shelve_off.status_code,
                200,
                f'[{actor_label}] toggle-shelve(False) failed: {shelve_off.data}',
            )
            self.assertFalse(shelve_off.data['is_temporarily_shelved'])

            # 4. PATCH /api/finished-goods/<id>/ — نفس payload client.ts
            stock = FinishedGoodsStock.objects.get(model=model)
            self.assertEqual(stock.total_received_pieces, 64)
            fg_patch = client.patch(
                f'/api/finished-goods/{stock.client_id}/',
                {
                    'farsha_number': '12',
                    'unit_price': 175.5,
                    'description': f'وصف {model_code}',
                },
                format='json',
            )
            self.assertEqual(
                fg_patch.status_code,
                200,
                f'[{actor_label}] PATCH /api/finished-goods/ failed: {fg_patch.data}',
            )
            self.assertEqual(fg_patch.data['farsha_number'], '12')
            self.assertEqual(fg_patch.data['unit_price'], 175.5)

            # 5. POST /api/accounting/customers/ — نفس payload client.ts
            cust_res = client.post(
                '/api/accounting/customers/',
                {
                    'name': f'عميل اختبار {actor_label} {model_code}',
                    'discount_percentage': 10,
                    'phone': '01011223344',
                    'address': 'القاهرة',
                    'is_active': True,
                },
                format='json',
            )
            self.assertEqual(
                cust_res.status_code,
                201,
                f'[{actor_label}] POST /api/accounting/customers/ failed: {cust_res.data}',
            )
            cust_id = cust_res.data['id']
            cust_obj = Customer.objects.get(client_id=cust_id)
            self.assertEqual(cust_obj.created_by_id, expected_actor.pk)

            # 6. POST /api/accounting/invoices/ — نفس payload client.ts
            inv_res = client.post(
                '/api/accounting/invoices/',
                {
                    'customer_id': cust_id,
                    'invoice_date': '2026-12-01',
                    'notes': f'فاتورة {actor_label}',
                    'items': [
                        {
                            'model_id': model.client_id,
                            'model_code': model.model_code,
                            'quantity_pieces': 10,
                        }
                    ],
                },
                format='json',
            )
            self.assertEqual(
                inv_res.status_code,
                201,
                f'[{actor_label}] POST /api/accounting/invoices/ failed: {inv_res.data}',
            )
            inv_id = inv_res.data['id']
            inv_obj = Invoice.objects.get(client_id=inv_id)
            self.assertEqual(inv_obj.created_by_id, expected_actor.pk)
            self.assertEqual(inv_obj.total_amount, Decimal('1579.50'))  # 10 * 175.50 * 0.90

            stock.refresh_from_db()
            self.assertEqual(stock.total_sold_pieces, 10)
            self.assertEqual(stock.available_pieces, 54)

            # 7. POST /api/accounting/invoices/<id>/cancel/ — نفس payload client.ts
            cancel_res = client.post(
                f'/api/accounting/invoices/{inv_id}/cancel/',
                {'cancel_reason': f'إلغاء اختباري ({actor_label})'},
                format='json',
            )
            self.assertEqual(
                cancel_res.status_code,
                200,
                f'[{actor_label}] POST cancel invoice failed: {cancel_res.data}',
            )
            self.assertEqual(cancel_res.data['status'], 'cancelled')
            inv_obj.refresh_from_db()
            self.assertEqual(inv_obj.cancelled_by_id, expected_actor.pk)

            stock.refresh_from_db()
            self.assertEqual(stock.total_sold_pieces, 0)
            self.assertEqual(stock.available_pieces, 64)

    def test_full_phase1_and_phase2_endpoints_as_regular_user_real_auth(self):
        """اختبار جميع نقاط المرحلة 1 و 2 بحساب مستخدم عادي مسجّل عبر /api/auth/login/."""
        regular_client = self._login_client('production_lead', self.regular_password)
        # موديل 555 مع سجلات فرز بعد المكن وبمصنع
        self._run_full_phase1_and_phase2_flow_for(
            actor_label='regular_with_qc',
            client=regular_client,
            expected_actor=self.regular_user,
            model_code='555',
            with_after_sewing_qc=True,
            factory=self.factory,
            send_numeric_pk=False,
        )
        # موديل 556 بدون سجلات فرز بعد المكن وبدون مصنع (factory=None) وبإرسال pk رقمي
        self._run_full_phase1_and_phase2_flow_for(
            actor_label='regular_no_qc_no_factory',
            client=regular_client,
            expected_actor=self.regular_user,
            model_code='556',
            with_after_sewing_qc=False,
            factory=None,
            send_numeric_pk=True,
        )

    def test_full_phase1_and_phase2_endpoints_as_sudo_real_auth(self):
        """اختبار جميع نقاط المرحلة 1 و 2 بحساب الطوارئ Sudo مسجّل عبر /api/auth/login/."""
        sudo_client = self._login_client('sudo', self.sudo_password)
        # موديل 555-S بدون سجلات فرز بعد المكن وبدون مصنع (factory=None)
        self._run_full_phase1_and_phase2_flow_for(
            actor_label='sudo_no_qc_no_factory',
            client=sudo_client,
            expected_actor=self.sudo_user,
            model_code='555-S',
            with_after_sewing_qc=False,
            factory=None,
            send_numeric_pk=False,
        )
        # موديل 557-S مع سجلات فرز بعد المكن وبمصنع
        self._run_full_phase1_and_phase2_flow_for(
            actor_label='sudo_with_qc_with_factory',
            client=sudo_client,
            expected_actor=self.sudo_user,
            model_code='557-S',
            with_after_sewing_qc=True,
            factory=self.factory,
            send_numeric_pk=True,
        )
