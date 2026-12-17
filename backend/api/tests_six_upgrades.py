"""اختبارات التحديثات الستة:
1. دعم 3 كسور عشرية (0.001 — الجرام) في مخزن الإكسسوارات وصرفها وحركاتها.
2. السماح بتجاوز العدد المقصوص في قسم المكن عند تمرير allow_over_limit=True ورفضه بدونها + تسجيل AuditLog.
3. تزامن تعديل وحذف إكسسوارات الموديل من التصميم بعد صرفها (مرتجع/فرق للمخزن بدون مرتجع مزدوج + AuditLog).
4. المتطلبات الثانوية للموديلات (ModelSecondaryRequirement): القراءة والتحديث والتزامن مع الجاهزية + AuditLog.
"""
from decimal import Decimal
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    Role,
    UserProfile,
    Accessory,
    AccessoryTransaction,
    ModelItem,
    ModelAccessory,
    SewingDispatch,
    PackagingRequirement,
    ModelSecondaryRequirement,
    AuditLog,
    RANK_LEVEL_THREE,
)


def _make_user(username, **perms):
    role = Role.objects.create(
        name=f'role-{username}',
        permissions_json=perms,
        rank_level=RANK_LEVEL_THREE,
    )
    user = UserProfile(
        username=username,
        real_name=f'مستخدم {username}',
        role=role,
        rank_level=RANK_LEVEL_THREE,
        auth_token=f'tok-{username}',
        is_active=True,
    )
    user.set_password('pass1234')
    user.save()
    return user


class SixUpgradesBackendTests(TestCase):
    def setUp(self):
        self.user = _make_user(
            'ops_tester',
            accessories_warehouse_view=True,
            accessories_warehouse_edit=True,
            design_view=True,
            design_edit=True,
            sewing_view=True,
            sewing_edit=True,
            assembly_packaging_view=True,
            assembly_packaging_edit=True,
            model_secondary_requirements=True,
        )
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.user.auth_token}')

    # ------------------------------------------------------------------
    # 1. دعم 3 كسور عشرية (0.005 و 3.240) في الإكسسوارات
    # ------------------------------------------------------------------
    def test_accessory_three_decimal_places_create_update_transact_and_issue(self):
        # إنشاء صنف بوحدة كيلو وبرصيد 3.240 وحد تنبيه 0.005
        res_create = self.client.post(
            '/api/accessories/',
            {
                'name': 'خيط أوفر أسود',
                'code': 'THR-001',
                'unit': 'كيلو',
                'quantity': '3.240',
                'min_threshold': '0.005',
                'usage_type': 'stock',
            },
            format='json',
        )
        self.assertEqual(res_create.status_code, status.HTTP_201_CREATED)
        self.assertAlmostEqual(res_create.data['quantity'], 3.24, places=3)
        self.assertAlmostEqual(res_create.data['min_threshold'], 0.005, places=3)

        acc = Accessory.objects.get(code='THR-001')
        self.assertEqual(acc.current_stock, Decimal('3.240'))
        self.assertEqual(acc.min_threshold, Decimal('0.005'))

        # توريد 0.005 كيلو (5 جرام)
        res_add = self.client.post(
            '/api/accessories/record_transaction/',
            {
                'accessory_id': acc.client_id,
                'operation': 'add',
                'amount': '0.005',
                'notes': 'توريد 5 جرام',
            },
            format='json',
        )
        self.assertEqual(res_add.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('3.245'))

        # ربط إكسسوار بموديل بكمية 0.005 ثم صرفه فعلياً بدقة 0.005
        model = ModelItem.objects.create(
            model_code='M-3DEC-1',
            status='في القص',
            target_cut_quantity=100,
        )
        res_macc = self.client.post(
            '/api/model-accessories/',
            {
                'model_id': str(model.pk),
                'accessory_id': acc.client_id,
                'accessory_code': acc.code,
                'accessory_name': acc.name,
                'target_type': 'shirt',
                'piece_consumption': '0.005',
                'planned_quantity': '0.005',
                'unit': 'كيلو',
            },
            format='json',
        )
        self.assertEqual(res_macc.status_code, status.HTTP_201_CREATED)
        m_acc = ModelAccessory.objects.get(model=model)
        self.assertEqual(m_acc.piece_consumption, Decimal('0.005'))
        self.assertEqual(m_acc.planned_quantity, Decimal('0.005'))

        res_issue = self.client.post(
            f'/api/models/{model.pk}/issue_accessories/',
            {
                'issued_to': 'ورشة النور',
                'quantities': {str(m_acc.pk): '0.005'},
            },
            format='json',
        )
        self.assertEqual(res_issue.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        m_acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('3.240'))
        self.assertTrue(m_acc.is_issued)
        self.assertEqual(m_acc.issued_quantity, Decimal('0.005'))
        deduct_txn = AccessoryTransaction.objects.filter(
            accessory=acc, model=model, operation='deduct'
        ).first()
        self.assertIsNotNone(deduct_txn)
        self.assertEqual(deduct_txn.amount, Decimal('0.005'))

    # ------------------------------------------------------------------
    # 2. تجاوز العدد المقصوص في قسم المكن بـ allow_over_limit + AuditLog
    # ------------------------------------------------------------------
    def test_sewing_dispatch_over_limit_rejected_without_flag_and_allowed_with_flag(self):
        model = ModelItem.objects.create(
            model_code='M-SEW-OVER-1',
            status='في قسم المكن',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'sewing', 'pants': 'sewing'},
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            cut_pants_pieces=100,
            accessories_ready_for_sewing=True,
        )

        # بدون allow_over_limit -> مرفوض (400)
        res_denied = self.client.post(
            f'/api/models/{model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 125,
                'expected_delivery_date': '2026-12-10',
                'piece_type': 'shirt',
            },
            format='json',
        )
        self.assertEqual(res_denied.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(SewingDispatch.objects.filter(model=model).count(), 0)

        # مع allow_over_limit=True -> مقبول (200) ويُسجّل في AuditLog
        res_allowed = self.client.post(
            f'/api/models/{model.pk}/dispatch_to_sewing/',
            {
                'workshop_name': 'ورشة الأمل',
                'pieces_count': 125,
                'expected_delivery_date': '2026-12-10',
                'piece_type': 'shirt',
                'allow_over_limit': True,
            },
            format='json',
        )
        self.assertEqual(res_allowed.status_code, status.HTTP_200_OK)
        self.assertEqual(SewingDispatch.objects.filter(model=model, pieces_count=125).count(), 1)
        audit = AuditLog.objects.filter(
            target_name__icontains='M-SEW-OVER-1',
            details__icontains='تجاوز العدد المقصوص',
        ).first()
        self.assertIsNotNone(audit)

    # ------------------------------------------------------------------
    # 3. تعديل وحذف إكسسوار من التصميم بعد صرفه للمكن + مرتجع + AuditLog
    # ------------------------------------------------------------------
    def test_edit_and_delete_issued_model_accessory_syncs_stock_and_logs_audit(self):
        acc = Accessory.objects.create(
            name='بادج معدني',
            code='BDG-99',
            unit='كيلو',
            current_stock=Decimal('10.000'),
            usage_type='stock',
        )
        model = ModelItem.objects.create(
            model_code='M-BADGE-1',
            status='في قسم المكن',
            target_cut_quantity=100,
        )
        m_acc = ModelAccessory.objects.create(
            model=model,
            accessory_id_ref=acc.client_id,
            accessory_code=acc.code,
            accessory_name=acc.name,
            target_type='shirt',
            piece_consumption=Decimal('0.032'),
            planned_quantity=Decimal('3.240'),
            unit='كيلو',
        )

        # صرف الإكسسوار فعلياً (3.240) -> الرصيد يصبح 6.760
        res_issue = self.client.post(
            f'/api/models/{model.pk}/issue_accessories/',
            {'issued_to': 'ورشة المكن'},
            format='json',
        )
        self.assertEqual(res_issue.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('6.760'))

        # أ) تقليل الكمية من التصميم (3.240 -> 2.000) => مرتجع 1.240 للمخزن (الرصيد: 8.000)
        res_dec = self.client.patch(
            f'/api/model-accessories/{m_acc.pk}/',
            {'planned_quantity': '2.000'},
            format='json',
        )
        self.assertEqual(res_dec.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        m_acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('8.000'))
        self.assertEqual(m_acc.issued_quantity, Decimal('2.000'))

        # ب) زيادة الكمية من التصميم عبر update_plan (2.000 -> 2.505) => خصم فرق 0.505 (الرصيد: 7.495)
        res_inc = self.client.post(
            f'/api/models/{model.pk}/update_plan/',
            {'accQuantities': {str(m_acc.pk): '2.505'}},
            format='json',
        )
        self.assertEqual(res_inc.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        m_acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('7.495'))
        self.assertEqual(m_acc.issued_quantity, Decimal('2.505'))

        # ج) تعديل مكرر بنفس القيمة (2.505) => لا حركة ولا مرتجع مزدوج
        txn_count_before = AccessoryTransaction.objects.filter(accessory=acc).count()
        res_noop = self.client.patch(
            f'/api/model-accessories/{m_acc.pk}/',
            {'planned_quantity': '2.505'},
            format='json',
        )
        self.assertEqual(res_noop.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('7.495'))
        self.assertEqual(AccessoryTransaction.objects.filter(accessory=acc).count(), txn_count_before)

        # د) حذف الإكسسوار من التصميم (إلغاء البادج) => مرتجع كامل 2.505 للمخزن (الرصيد يرجع 10.000 تماماً)
        res_del = self.client.delete(f'/api/model-accessories/{m_acc.pk}/')
        self.assertEqual(res_del.status_code, status.HTTP_200_OK)
        acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('10.000'))
        self.assertFalse(ModelAccessory.objects.filter(pk=m_acc.pk).exists())

        # التحقق من تسجيل حركة المرتجع + AuditLog
        refund_txn = AccessoryTransaction.objects.filter(
            accessory=acc, model=model, operation='add', amount=Decimal('2.505')
        ).first()
        self.assertIsNotNone(refund_txn)
        audit = AuditLog.objects.filter(
            details__icontains='تعديل إكسسوارات التصميم بعد الصرف',
            target_name__icontains='M-BADGE-1',
        ).first()
        self.assertIsNotNone(audit)

        # هـ) محاولة حذف ثانية تعطي 404 ولا يحدث مرتجع مزدوج
        res_del_again = self.client.delete(f'/api/model-accessories/{m_acc.pk}/')
        self.assertEqual(res_del_again.status_code, status.HTTP_404_NOT_FOUND)
        acc.refresh_from_db()
        self.assertEqual(acc.current_stock, Decimal('10.000'))

    # ------------------------------------------------------------------
    # 4. المتطلبات الثانوية للموديلات (ModelSecondaryRequirement)
    # ------------------------------------------------------------------
    def test_model_secondary_requirements_list_update_sync_and_audit(self):
        model = ModelItem.objects.create(
            model_code='M-SECREQ-1',
            model_type='صيفي',
            status='في التعبئة والتغليف',
            target_cut_quantity=200,
        )

        # GET قائمة -> ينشئ السجل تلقائياً للموديل النشط
        res_list = self.client.get('/api/model-secondary-requirements/')
        self.assertEqual(res_list.status_code, status.HTTP_200_OK)
        self.assertTrue(any(row['model_code'] == 'M-SECREQ-1' for row in res_list.data))
        self.assertTrue(ModelSecondaryRequirement.objects.filter(model=model).exists())

        # PATCH تحديث الأقسام الثلاثة (التصوير / الباركود / الكروت — بدون ورق التصوير أو حالة الباركود)
        res_patch = self.client.patch(
            f'/api/model-secondary-requirements/{model.pk}/',
            {
                'photo_status': 'in_progress',
                'photo_sent_qty': 4,
                'photo_received_qty': 1,
                'photo_studio_name': 'استوديو النيل',
                'photo_sent_date': '2026-11-28',
                'photo_notes': 'تصوير عينة صيفي',
                'barcode_requested_qty': 500,
                'barcode_notes': 'طباعة مقاسات 2-4-6-8',
                'cards_status': 'received',
                'cards_printer_name': 'أحمد محمود',
                'cards_ordered_date': '2026-11-25',
                'cards_received_date': '2026-11-29',
                'cards_notes': 'تم لصق الباركود على الكروت',
            },
            format='json',
        )
        self.assertEqual(res_patch.status_code, status.HTTP_200_OK)
        self.assertEqual(res_patch.data['photo_status'], 'in_progress')
        self.assertEqual(res_patch.data['photo_studio_name'], 'استوديو النيل')
        self.assertEqual(res_patch.data['photo_outstanding_qty'], 3)
        self.assertEqual(res_patch.data['barcode_requested_qty'], 500)
        self.assertEqual(res_patch.data['barcode_notes'], 'طباعة مقاسات 2-4-6-8')
        self.assertEqual(res_patch.data['cards_status'], 'received')
        self.assertEqual(res_patch.data['cards_printer_name'], 'أحمد محمود')
        self.assertEqual(res_patch.data['cards_employee_name'], 'أحمد محمود')
        self.assertEqual(res_patch.data['cards_ordered_date'], '2026-11-25')
        self.assertEqual(res_patch.data['cards_received_date'], '2026-11-29')
        self.assertFalse(res_patch.data['is_all_complete'])

        # التحقق من مزامنة PackagingRequirement تلقائياً (جاهزية الموديلات) بدون الاعتماد على photo_paper_status
        pkg = PackagingRequirement.objects.get(model=model)
        self.assertEqual(pkg.photography_sent_qty, 4)
        self.assertEqual(pkg.photography_received_qty, 1)
        self.assertEqual(pkg.photography_outstanding_qty, 3)
        self.assertIsNotNone(pkg.sent_to_photo_date)
        self.assertEqual(pkg.sent_to_print_cards_date.isoformat(), '2026-11-25')
        self.assertEqual(pkg.received_printed_cards_date.isoformat(), '2026-11-29')
        self.assertFalse(pkg.is_complete)

        # إتمام التصوير فقط مع بقاء photo_paper_status='not_started' و barcode_status='not_started'
        # يجب أن يكتمل is_all_complete و PackagingRequirement.is_complete بالكامل
        res_complete = self.client.patch(
            f'/api/model-secondary-requirements/{model.pk}/',
            {
                'photo_status': 'received',
                'photo_received_qty': 4,
                'photo_received_date': '2026-11-30',
                'cards_employee_name': 'محمد علي',
            },
            format='json',
        )
        self.assertEqual(res_complete.status_code, status.HTTP_200_OK)
        self.assertEqual(res_complete.data['photo_paper_status'], 'not_started')
        self.assertEqual(res_complete.data['barcode_status'], 'not_started')
        self.assertEqual(res_complete.data['cards_printer_name'], 'محمد علي')
        self.assertEqual(res_complete.data['cards_employee_name'], 'محمد علي')
        self.assertTrue(res_complete.data['is_all_complete'])

        pkg.refresh_from_db()
        self.assertTrue(pkg.is_complete)
        self.assertEqual(pkg.photography_outstanding_qty, 0)
        self.assertEqual(pkg.received_from_photo_date.isoformat(), '2026-11-30')

        # التحقق من تسجيل AuditLog
        audit = AuditLog.objects.filter(
            section='المتطلبات الثانوية للموديلات',
            target_name='M-SECREQ-1',
        ).first()
        self.assertIsNotNone(audit)
        self.assertTrue(len(audit.changes) >= 1)

        # التحقق من أن photo_paper_status وحده لا يُكمل الكروت أو PackagingRequirement
        model2 = ModelItem.objects.create(
            model_code='M-SECREQ-2',
            model_type='ولادي',
            status='في التعبئة والتغليف',
            target_cut_quantity=150,
        )
        res_m2 = self.client.patch(
            f'/api/model-secondary-requirements/{model2.pk}/',
            {
                'photo_status': 'received',
                'photo_sent_date': '2026-12-01',
                'photo_received_date': '2026-12-02',
                'photo_paper_status': 'received',
                'cards_status': 'not_started',
            },
            format='json',
        )
        self.assertEqual(res_m2.status_code, status.HTTP_200_OK)
        self.assertFalse(res_m2.data['is_all_complete'])
        pkg2 = PackagingRequirement.objects.get(model=model2)
        self.assertIsNone(pkg2.received_printed_cards_date)
        self.assertFalse(pkg2.is_complete)

        # التحقق من منع غير المصرح له
        unpriv = _make_user('no_sec_perm', fabric_warehouse_view=True)
        unpriv_client = APIClient()
        unpriv_client.credentials(HTTP_AUTHORIZATION=f'Bearer {unpriv.auth_token}')
        res_forbidden = unpriv_client.get('/api/model-secondary-requirements/')
        self.assertEqual(res_forbidden.status_code, status.HTTP_403_FORBIDDEN)
