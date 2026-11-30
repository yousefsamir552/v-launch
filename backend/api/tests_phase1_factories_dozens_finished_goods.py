from decimal import Decimal
import secrets

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AuditLog,
    DozenProductionLog,
    DozenProductionRun,
    FactoryBrand,
    FinishedGoodsStock,
    ModelItem,
    ModelTimeline,
    QCRecord,
    Role,
    SizeDef,
    UserProfile,
)


class Phase1FactoriesDozensFinishedGoodsTests(TestCase):
    """اختبارات المرحلة الأولى الشاملة: المصانع/البراندات، قسم الدست، ومخزن الإنتاج التام."""

    def setUp(self):
        self.size_def = SizeDef.objects.create(
            name='أطفال وسط',
            values='4, 6, 8, 10',
        )

        # 1. حساب sudo (صلاحيات كاملة افتراضياً)
        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='المدير المطلق',
            is_sudo=True,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 2. حساب مشرف عام (غير sudo حتى تُسجَّل عملياته في AuditLog)
        self.ops_role = Role.objects.create(
            name='مشرف تشغيل كامل',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'assembly_packaging_view': True,
                'assembly_packaging_edit': True,
                'edit_header_settings': True,
                'dozens_packing': True,
                'finished_goods_warehouse': True,
                'manage_finished_goods_prices': True,
            },
        )
        self.ops_user = UserProfile.objects.create(
            username='ops_manager',
            real_name='أحمد مشرف التشغيل',
            role=self.ops_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 3. حساب أمين مخزن إنتاج تام بدون صلاحية الأسعار
        self.fg_no_price_role = Role.objects.create(
            name='أمين مخزن تام بدون أسعار',
            permissions_json={
                'finished_goods_warehouse': True,
                'manage_finished_goods_prices': False,
                'view_assembly_prices': False,
                'edit_assembly_prices': False,
            },
        )
        self.fg_no_price_user = UserProfile.objects.create(
            username='fg_clerk',
            real_name='أمين المخزن التام',
            role=self.fg_no_price_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

        # 4. حساب مستخدم محدود بدون أي من الصلاحيات الجديدة
        self.limited_role = Role.objects.create(
            name='مستخدم محدود',
            permissions_json={
                'cutting_view': True,
            },
        )
        self.limited_user = UserProfile.objects.create(
            username='limited_user',
            real_name='موظف محدود',
            role=self.limited_role,
            is_active=True,
            auth_token=secrets.token_hex(24),
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return client

    def _create_ready_model(self, code: str, factory: FactoryBrand = None, total_good: int = 1208) -> ModelItem:
        model = ModelItem.objects.create(
            model_code=code,
            model_type='أولادي',
            factory=factory,
            size_category_id=self.size_def.client_id,
            status='جاهز للدَست',
            target_cut_quantity=total_good,
            total_cut_pieces=total_good,
            garment_composition='single_piece',
            garment_parts=['single'],
            part_stages={'single': 'dest'},
            count_after_sewing=total_good,
            design_notes='خامة قطن صيفي',
        )
        # توزيع أعداد العد بعد المكن على ألوان ومقاسات
        sizes = ['4', '6', '8', '10']
        per_cell = total_good // len(sizes)
        remainder = total_good % len(sizes)
        for idx, sz in enumerate(sizes):
            qty = per_cell + (remainder if idx == 0 else 0)
            QCRecord.objects.create(
                model=model,
                stage='after_sewing',
                part_type='single',
                color_name='أزرق سماوي',
                size=sz,
                pieces_cut=qty,
                counted_pieces=qty,
                defect_pieces=0,
                checked_by='فاحص الجودة',
            )
        return model

    # ------------------------------------------------------------------
    # 1. المصانع / البراندات + ربطها بالموديلات
    # ------------------------------------------------------------------
    def test_factory_brand_crud_model_link_and_audit_log(self):
        ops = self._client_for(self.ops_user)
        limited = self._client_for(self.limited_user)

        # غير المصرح له يُمنع من إنشاء مصنع (403) لكنه يستطيع القراءة (200)
        denied = limited.post('/api/factories/', {'name': 'مصنع مرفوض'}, format='json')
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(limited.get('/api/factories/').status_code, 200)

        # إنشاء مصنع جديد
        create_res = ops.post(
            '/api/factories/',
            {'name': 'براند جونيور', 'logo_url': 'https://cdn.example.com/junior.png'},
            format='json',
        )
        self.assertEqual(create_res.status_code, 201)
        fac_id = create_res.data['id']
        self.assertEqual(create_res.data['name'], 'براند جونيور')
        self.assertEqual(create_res.data['logo_url'], 'https://cdn.example.com/junior.png')
        self.assertTrue(create_res.data['is_active'])

        # رفض الاسم المكرر
        dup_res = ops.post('/api/factories/', {'name': 'براند جونيور'}, format='json')
        self.assertEqual(dup_res.status_code, 400)

        # تعديل الاسم وتعطيل/تفعيل
        patch_res = ops.patch(
            f'/api/factories/{fac_id}/',
            {'name': 'براند جونيور المطور', 'is_active': False},
            format='json',
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.data['name'], 'براند جونيور المطور')
        self.assertFalse(patch_res.data['is_active'])

        ops.patch(f'/api/factories/{fac_id}/', {'is_active': True}, format='json')

        # إنشاء موديل مرتبط بالمصنع عبر POST /api/models/
        model_res = ops.post(
            '/api/models/',
            {
                'model_code': 'JR-901',
                'model_type': 'أولادي',
                'factory_id': fac_id,
                'size_category_id': self.size_def.client_id,
                'target_cut_quantity': 600,
                'image': 'https://cdn.example.com/m901.jpg',
            },
            format='json',
        )
        self.assertEqual(model_res.status_code, 201)
        self.assertEqual(model_res.data['factory_id'], fac_id)
        self.assertEqual(model_res.data['factory_name'], 'براند جونيور المطور')
        self.assertEqual(model_res.data['factory_logo_url'], 'https://cdn.example.com/junior.png')

        # التحقق من ظهور المصانع والموديل ببيانات المصنع في /api/state/
        state_res = ops.get('/api/state/')
        self.assertEqual(state_res.status_code, 200)
        self.assertTrue(any(f['id'] == fac_id for f in state_res.data['factories']))
        state_model = next(m for m in state_res.data['models'] if m['model_code'] == 'JR-901')
        self.assertEqual(state_model['factory_name'], 'براند جونيور المطور')

        # تعديل المصنع المرتبط بالموديل عبر PATCH /api/models/<id>/
        fac2 = FactoryBrand.objects.create(name='مصنع النخبة', logo_url='https://cdn.example.com/elite.png')
        upd_model = ops.patch(
            f"/api/models/{model_res.data['id']}/",
            {'factory_id': fac2.client_id},
            format='json',
        )
        self.assertEqual(upd_model.status_code, 200)
        self.assertEqual(upd_model.data['factory_name'], 'مصنع النخبة')

        # التحقق من تسجيل عمليات المصانع في AuditLog
        self.assertTrue(
            AuditLog.objects.filter(section='المصانع والبراندات', action_type='create').exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(section='المصانع والبراندات', action_type='update').exists()
        )

    # ------------------------------------------------------------------
    # 2. تشغيل الدست + دفعة 50 دستة ثم 50 دستة و 8 قطع + تغذية المخزن التام
    # ------------------------------------------------------------------
    def test_dozens_batches_and_instant_finished_goods_stock_accumulation(self):
        fac = FactoryBrand.objects.create(name='مصنع الأمل')
        model = self._create_ready_model('DZ-100', factory=fac, total_good=1208)
        ops = self._client_for(self.ops_user)

        # الموديل يظهر في قائمة الجاهز للدست بالعدد الفعلي بعد المكن ومصفوفة الألوان والمقاسات
        dash0 = ops.get('/api/dozens/')
        self.assertEqual(dash0.status_code, 200)
        self.assertEqual(len(dash0.data['ready']), 1)
        ready_item = dash0.data['ready'][0]
        self.assertEqual(ready_item['model_code'], 'DZ-100')
        self.assertEqual(ready_item['actual_pieces'], 1208)
        self.assertEqual(ready_item['expected_dozens'], 100)
        self.assertEqual(ready_item['expected_remainder_pieces'], 8)
        self.assertEqual(ready_item['after_sewing_matrix']['grand_total'], 1208)

        # إدخال الموديل لتصنيع الدست
        start_res = ops.post('/api/dozens/start/', {'model_id': model.client_id}, format='json')
        self.assertEqual(start_res.status_code, 201)
        run_id = start_res.data['id']
        self.assertEqual(start_res.data['actual_pieces'], 1208)
        self.assertEqual(start_res.data['expected_dozens'], 100)
        self.assertEqual(start_res.data['expected_remainder_pieces'], 8)
        self.assertIsNotNone(start_res.data['started_at'])

        # رفض إدخال نفس الموديل مرتين
        dup_start = ops.post('/api/dozens/start/', {'model_id': model.client_id}, format='json')
        self.assertEqual(dup_start.status_code, 400)

        # رفض دفعة غير صالحة (قطع إضافية > 11 أو صفر)
        bad_extra = ops.post(
            f'/api/dozens/{run_id}/record-batch/',
            {'dozens_count': 1, 'extra_pieces': 12},
            format='json',
        )
        self.assertEqual(bad_extra.status_code, 400)
        bad_zero = ops.post(
            f'/api/dozens/{run_id}/record-batch/',
            {'dozens_count': 0, 'extra_pieces': 0},
            format='json',
        )
        self.assertEqual(bad_zero.status_code, 400)

        # الدفعة الأولى: 50 دستة (600 قطعة)
        batch1 = ops.post(
            f'/api/dozens/{run_id}/record-batch/',
            {'dozens_count': 50, 'extra_pieces': 0, 'notes': 'دفعة أولى'},
            format='json',
        )
        self.assertEqual(batch1.status_code, 201)
        self.assertEqual(batch1.data['completed_pieces'], 600)
        self.assertEqual(batch1.data['completed_dozens'], 50)
        self.assertEqual(batch1.data['completed_remainder_pieces'], 0)
        self.assertEqual(batch1.data['remaining_pieces'], 608)
        self.assertEqual(batch1.data['remaining_dozens'], 50)
        self.assertEqual(batch1.data['remaining_remainder_pieces'], 8)
        self.assertIsNone(batch1.data['completed_at'])

        # ظهور الموديل فوراً في مخزن الإنتاج التام بعد أول دفعة (600 قطعة = 50 دستة)
        stock = FinishedGoodsStock.objects.get(model=model)
        self.assertEqual(stock.total_received_pieces, 600)
        self.assertEqual(stock.available_pieces, 600)

        fg_res1 = ops.get('/api/finished-goods/')
        self.assertEqual(fg_res1.status_code, 200)
        self.assertEqual(len(fg_res1.data), 1)
        self.assertEqual(fg_res1.data[0]['model_code'], 'DZ-100')
        self.assertEqual(fg_res1.data[0]['available_pieces'], 600)
        self.assertEqual(fg_res1.data[0]['available_dozens'], 50)
        self.assertEqual(fg_res1.data[0]['available_remainder_pieces'], 0)

        # الدفعة الثانية: 50 دستة و 8 قطع (608 قطعة) -> اكتمال الموديل تلقائياً
        batch2 = ops.post(
            f'/api/dozens/{run_id}/record-batch/',
            {'dozens_count': 50, 'extra_pieces': 8, 'notes': 'تقفيل نهائي'},
            format='json',
        )
        self.assertEqual(batch2.status_code, 201)
        self.assertEqual(batch2.data['completed_pieces'], 1208)
        self.assertEqual(batch2.data['completed_dozens'], 100)
        self.assertEqual(batch2.data['completed_remainder_pieces'], 8)
        self.assertEqual(batch2.data['remaining_pieces'], 0)
        self.assertIsNotNone(batch2.data['completed_at'])
        self.assertEqual(len(batch2.data['logs']), 2)

        # تراكم الرصيد بدقة في مخزن الإنتاج التام + تحديث حالة الموديل
        stock.refresh_from_db()
        model.refresh_from_db()
        self.assertEqual(stock.total_received_pieces, 1208)
        self.assertEqual(stock.available_pieces, 1208)
        self.assertEqual(stock.available_dozens, 100)
        self.assertEqual(stock.available_remainder_pieces, 8)
        self.assertEqual(model.status, 'مخزن الإنتاج التام')

        # التحقق من انتقاله إلى قائمة المكتملة في GET /api/dozens/
        dash_final = ops.get('/api/dozens/')
        self.assertEqual(len(dash_final.data['ready']), 0)
        self.assertEqual(len(dash_final.data['in_progress']), 0)
        self.assertEqual(len(dash_final.data['completed']), 1)

        # التحقق من تسجيل ModelTimeline و AuditLog
        self.assertGreaterEqual(ModelTimeline.objects.filter(model=model, stage='قسم الدَست').count(), 3)
        self.assertGreaterEqual(AuditLog.objects.filter(section='قسم الدست').count(), 3)

    # ------------------------------------------------------------------
    # 3. التنزيل المؤقت وإعادة التشغيل
    # ------------------------------------------------------------------
    def test_dozens_temporary_shelve_and_reactivate(self):
        model = self._create_ready_model('DZ-SHELVE', total_good=250)
        ops = self._client_for(self.ops_user)

        start = ops.post('/api/dozens/start/', {'model_id': model.client_id}, format='json')
        run_id = start.data['id']
        ops.post(f'/api/dozens/{run_id}/record-batch/', {'dozens_count': 10}, format='json')

        # تنزيل مؤقت مع ملاحظة
        shelve_res = ops.post(
            f'/api/dozens/{run_id}/toggle-shelve/',
            {'shelved': True, 'note': 'عجز 130 قطعة مؤقتاً'},
            format='json',
        )
        self.assertEqual(shelve_res.status_code, 200)
        self.assertTrue(shelve_res.data['is_temporarily_shelved'])
        self.assertIsNotNone(shelve_res.data['shelved_at'])
        self.assertEqual(shelve_res.data['shelved_note'], 'عجز 130 قطعة مؤقتاً')

        dash1 = ops.get('/api/dozens/')
        self.assertEqual(len(dash1.data['in_progress']), 0)
        self.assertEqual(len(dash1.data['shelved']), 1)

        # إعادة التشغيل
        unshelve_res = ops.post(
            f'/api/dozens/{run_id}/toggle-shelve/',
            {'shelved': False},
            format='json',
        )
        self.assertEqual(unshelve_res.status_code, 200)
        self.assertFalse(unshelve_res.data['is_temporarily_shelved'])
        self.assertIsNone(unshelve_res.data['shelved_at'])

        dash2 = ops.get('/api/dozens/')
        self.assertEqual(len(dash2.data['in_progress']), 1)
        self.assertEqual(len(dash2.data['shelved']), 0)

        self.assertTrue(
            AuditLog.objects.filter(section='قسم الدست', action_type='status_change').count() >= 2
        )

    # ------------------------------------------------------------------
    # 4. مخزن الإنتاج التام: رقم الفرشة، السعر، الإجمالي، والصلاحيات (403)
    # ------------------------------------------------------------------
    def test_finished_goods_farsha_pricing_permissions_and_audit(self):
        fac = FactoryBrand.objects.create(name='براند النجوم')
        model = self._create_ready_model('FG-200', factory=fac, total_good=240)
        ops = self._client_for(self.ops_user)
        fg_clerk = self._client_for(self.fg_no_price_user)
        limited = self._client_for(self.limited_user)
        sudo_client = self._client_for(self.sudo_user)

        # إدخال الدست وتقفيل 10 دست (120 قطعة)
        start = ops.post('/api/dozens/start/', {'model_id': model.client_id}, format='json')
        ops.post(f"/api/dozens/{start.data['id']}/record-batch/", {'dozens_count': 10}, format='json')

        stock = FinishedGoodsStock.objects.get(model=model)

        # 1) مستخدم غير مصرح له: 403 على الدست والمخزن التام
        self.assertEqual(limited.get('/api/dozens/').status_code, 403)
        self.assertEqual(limited.post('/api/dozens/start/', {'model_id': model.client_id}, format='json').status_code, 403)
        self.assertEqual(limited.get('/api/finished-goods/').status_code, 403)
        self.assertEqual(
            limited.patch(f'/api/finished-goods/{stock.client_id}/', {'farsha_number': '1'}, format='json').status_code,
            403,
        )

        # 2) أمين مخزن إنتاج تام بدون صلاحية الأسعار:
        #    يرى الأرصدة لكن unit_price و total_value مخفيان (None)
        clerk_list = fg_clerk.get('/api/finished-goods/')
        self.assertEqual(clerk_list.status_code, 200)
        self.assertEqual(len(clerk_list.data), 1)
        self.assertIsNone(clerk_list.data[0]['unit_price'])
        self.assertIsNone(clerk_list.data[0]['total_value'])
        self.assertFalse(clerk_list.data[0]['can_manage_prices'])

        # يستطيع تسجيل رقم الفرشة (200)
        farsha_res = fg_clerk.patch(
            f'/api/finished-goods/{stock.client_id}/',
            {'farsha_number': '3'},
            format='json',
        )
        self.assertEqual(farsha_res.status_code, 200)
        self.assertEqual(farsha_res.data['farsha_number'], '3')
        self.assertIsNotNone(farsha_res.data['farsha_assigned_at'])

        # يُرفض عند محاولة تعديل سعر القطعة (403)
        price_denied = fg_clerk.patch(
            f'/api/finished-goods/{stock.client_id}/',
            {'unit_price': '150.00'},
            format='json',
        )
        self.assertEqual(price_denied.status_code, 403)

        # 3) مستخدم يملك manage_finished_goods_prices: يسجل السعر ويعدّل رقم الفرشة ويحسب الإجمالي بدقة
        price_ok = ops.patch(
            f'/api/finished-goods/{stock.client_id}/',
            {'unit_price': '125.50', 'farsha_number': '7', 'description': 'طقم صيفي فاخر'},
            format='json',
        )
        self.assertEqual(price_ok.status_code, 200)
        self.assertEqual(price_ok.data['unit_price'], 125.5)
        self.assertEqual(price_ok.data['total_value'], 15060.0)  # 120 * 125.50
        self.assertEqual(price_ok.data['farsha_number'], '7')
        self.assertEqual(price_ok.data['description'], 'طقم صيفي فاخر')
        self.assertTrue(price_ok.data['can_manage_prices'])

        # 4) sudo يملك كل الصلاحيات افتراضياً
        sudo_fg = sudo_client.get('/api/finished-goods/')
        self.assertEqual(sudo_fg.status_code, 200)
        self.assertEqual(sudo_fg.data[0]['total_value'], 15060.0)
        self.assertEqual(sudo_client.get('/api/dozens/').status_code, 200)

        # 5) تسجيل التعديلات في AuditLog
        fg_logs = AuditLog.objects.filter(section='مخزن الإنتاج التام')
        self.assertGreaterEqual(fg_logs.count(), 2)
