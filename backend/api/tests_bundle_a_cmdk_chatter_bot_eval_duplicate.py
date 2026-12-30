from datetime import date, timedelta
from decimal import Decimal
import uuid

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    Accessory,
    AccessoryTransaction,
    AuditLog,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    Customer,
    CuttingRecord,
    Fabric,
    FabricColor,
    FabricTransaction,
    FactoryBrand,
    HREmployee,
    HRJobTitle,
    Invoice,
    ModelAccessory,
    ModelChatterNote,
    ModelItem,
    ModelRequirement,
    ModelTimeline,
    PrintDispatch,
    QCRecord,
    Role,
    SewingDispatch,
    UserProfile,
    Workshop,
    WorkshopEvaluation,
)
from .models_chat import (
    CHAT_CONVERSATION_TYPE_DIRECT,
    CHAT_CONVERSATION_TYPE_GROUP,
    CHAT_SYSTEM_BOT_KEY,
    CHAT_SYSTEM_BOT_NAME,
    chat_user_key,
)
from .reports import get_workshop_evaluations_report
from .views_chat import emit_chat_bot_alert


def _make_role(name: str, perms=None, rank_level: int = 3) -> Role:
    return Role.objects.create(
        name=name,
        permissions_json=dict(perms or {}),
        rank_level=rank_level,
    )


def _make_user(username: str, real_name: str, role: Role = None, is_sudo: bool = False, rank_level: int = 3) -> UserProfile:
    return UserProfile.objects.create(
        username=username,
        real_name=real_name,
        role=role,
        is_sudo=is_sudo,
        rank_level=0 if is_sudo else rank_level,
        is_active=True,
        auth_token=f'tok-{uuid.uuid4().hex}',
    )


def _client_for(profile: UserProfile) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
    return client


class BundleABackendTests(TestCase):
    def setUp(self):
        self.sudo_user = _make_user('sudo', 'المدير الأعلى', is_sudo=True, rank_level=0)

        self.design_role = _make_role('مصمم', perms={'design_view': True, 'design_edit': True}, rank_level=3)
        self.design_user = _make_user('designer1', 'أحمد المصمم', role=self.design_role, rank_level=3)

        self.qc_role = _make_role('جودة', perms={'qc_view': True, 'qc_edit': True}, rank_level=3)
        self.qc_user = _make_user('qc1', 'محمود الجودة', role=self.qc_role, rank_level=3)

        self.hr_role = _make_role('موارد بشرية', perms={'hr_employees': True}, rank_level=2)
        self.hr_user = _make_user('hr_mgr', 'سارة HR', role=self.hr_role, rank_level=2)

        self.cust_only_role = _make_role('عملاء فقط', perms={'accounting_customers': True}, rank_level=3)
        self.cust_user = _make_user('acc_cust', 'كريم عملاء', role=self.cust_only_role, rank_level=3)

        self.inv_only_role = _make_role('فواتير فقط', perms={'accounting_invoices': True}, rank_level=3)
        self.inv_user = _make_user('acc_inv', 'نور فواتير', role=self.inv_only_role, rank_level=3)

        self.fab_role = _make_role('مخزن قماش', perms={'fabric_warehouse_view': True}, rank_level=3)
        self.fab_user = _make_user('fab_keeper', 'أمين قماش', role=self.fab_role, rank_level=3)

        self.factory_brand = FactoryBrand.objects.create(name='براند جونيور')

        self.fabric = Fabric.objects.create(name='قطن سنجل ليكرا', unit='كيلو', supplier='مورد النيل')
        self.fabric_color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='BLK-01',
            color_name='أسود',
            quantity=120.0,
            price_per_unit=180.0,
        )
        self.accessory = Accessory.objects.create(
            code='ACC-ZIP-99',
            name='سوستة معدن 20 سم',
            type_name='سوست',
            unit='قطعة',
            current_stock=Decimal('500.000'),
            min_threshold=Decimal('50.000'),
            price_per_unit=Decimal('4.50'),
        )

        self.model = ModelItem.objects.create(
            model_code='MOD-501',
            model_type='أولادي صيفي',
            factory=self.factory_brand,
            status='في المطبعة',
            size_category_id='size-kids-1',
            target_cut_quantity=200,
            total_cut_pieces=180,
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            design_notes='طباعة صدر + بنطلون ميلتون',
        )
        self.req = ModelRequirement.objects.create(
            model=self.model,
            color=self.fabric_color,
            part_name='تيشرت',
            planned_quantity=45.0,
            unit_price_snapshot=Decimal('180.00'),
        )
        self.m_acc = ModelAccessory.objects.create(
            model=self.model,
            accessory_id_ref=self.accessory.client_id,
            accessory_code=self.accessory.code,
            accessory_name=self.accessory.name,
            target_type='shirt',
            piece_consumption=Decimal('1.000'),
            planned_quantity=Decimal('200.000'),
            unit='قطعة',
            is_issued=True,
            issued_quantity=Decimal('200.000'),
            issued_to='خط 1',
            issued_at='2026-12-01 10:00',
            issued_by='أمين المخزن',
        )

        self.job = HRJobTitle.objects.create(title='فني قص', department='production')
        self.emp_rank3 = HREmployee.objects.create(
            employee_code='FP-303',
            name='علي عامل القص',
            job=self.job,
            rank_level=3,
        )
        self.emp_rank1 = HREmployee.objects.create(
            employee_code='FP-101',
            name='علي مدير المصنع',
            job=self.job,
            rank_level=1,
        )

        self.customer = Customer.objects.create(name='شركة الأمل للتجارة', phone='01099887766')
        self.invoice = Invoice.objects.create(
            invoice_number=1055,
            customer=self.customer,
            factory=self.factory_brand,
            total_amount=Decimal('15400.00'),
        )

    # -----------------------------------------------------------------------
    # 1) Global Search (Cmd+K / Ctrl+K) + Strict Permission Enforcement
    # -----------------------------------------------------------------------
    def test_global_search_strict_permissions_no_leak(self):
        # Design user searches for customer / invoice / employee / fabric / accessory: MUST NOT leak!
        design_client = _client_for(self.design_user)

        res_model = design_client.get('/api/global-search/?q=MOD-501')
        self.assertEqual(res_model.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_model.data['models']), 1)
        self.assertEqual(res_model.data['models'][0]['model_code'], 'MOD-501')
        self.assertEqual(res_model.data['models'][0]['factory_name'], 'براند جونيور')

        res_cust = design_client.get('/api/global-search/?q=الأمل')
        self.assertEqual(res_cust.status_code, status.HTTP_200_OK)
        self.assertEqual(res_cust.data['customers'], [])
        self.assertEqual(res_cust.data['invoices'], [])
        self.assertFalse(res_cust.data['allowed_categories']['customers'])
        self.assertFalse(res_cust.data['allowed_categories']['invoices'])

        res_inv = design_client.get('/api/global-search/?q=1055')
        self.assertEqual(res_inv.status_code, status.HTTP_200_OK)
        self.assertEqual(res_inv.data['invoices'], [])

        res_emp = design_client.get('/api/global-search/?q=علي')
        self.assertEqual(res_emp.status_code, status.HTTP_200_OK)
        self.assertEqual(res_emp.data['employees'], [])
        self.assertFalse(res_emp.data['allowed_categories']['employees'])

        res_fab = design_client.get('/api/global-search/?q=قطن')
        self.assertEqual(res_fab.status_code, status.HTTP_200_OK)
        self.assertEqual(res_fab.data['fabrics'], [])
        self.assertFalse(res_fab.data['allowed_categories']['fabrics'])

        res_acc = design_client.get('/api/global-search/?q=سوستة')
        self.assertEqual(res_acc.status_code, status.HTTP_200_OK)
        self.assertEqual(res_acc.data['accessories'], [])

        # HR user (rank 2): sees rank 3 employee ONLY, never rank 1, never customers/invoices/models
        hr_client = _client_for(self.hr_user)
        res_hr = hr_client.get('/api/global-search/?q=علي')
        self.assertEqual(res_hr.status_code, status.HTTP_200_OK)
        emp_codes = [e['employee_code'] for e in res_hr.data['employees']]
        self.assertIn('FP-303', emp_codes)
        self.assertNotIn('FP-101', emp_codes)
        self.assertEqual(res_hr.data['customers'], [])
        self.assertEqual(res_hr.data['invoices'], [])

        # Accounting customers-only user sees customers, NOT invoices
        cust_client = _client_for(self.cust_user)
        res_c = cust_client.get('/api/global-search/?q=الأمل')
        self.assertEqual(res_c.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_c.data['customers']), 1)
        self.assertEqual(res_c.data['invoices'], [])

        # Accounting invoices-only user sees invoices (even with Arabic digits or # prefix), NOT customers
        inv_client = _client_for(self.inv_user)
        res_i = inv_client.get('/api/global-search/?q=%23١٠٥٥')
        self.assertEqual(res_i.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_i.data['invoices']), 1)
        self.assertEqual(res_i.data['invoices'][0]['invoice_number'], 1055)
        self.assertEqual(res_i.data['customers'], [])

        # Fabric warehouse user sees fabrics, NOT accessories
        fab_client = _client_for(self.fab_user)
        res_f = fab_client.get('/api/global-search/?q=قطن')
        self.assertEqual(len(res_f.data['fabrics']), 1)
        res_fa = fab_client.get('/api/global-search/?q=سوستة')
        self.assertEqual(res_fa.data['accessories'], [])

        # Sudo sees everything including rank 1 employees
        sudo_client = _client_for(self.sudo_user)
        res_s_emp = sudo_client.get('/api/global-search/?q=علي')
        self.assertEqual(len(res_s_emp.data['employees']), 2)
        res_s_inv = sudo_client.get('/api/global-search/?q=1055')
        self.assertEqual(len(res_s_inv.data['invoices']), 1)

    # -----------------------------------------------------------------------
    # 2) ChatSystemBot (emit_chat_bot_alert + PATCH bot-alerts)
    # -----------------------------------------------------------------------
    def test_chat_system_bot_alerts_delivery_and_subscription(self):
        group_sub = ChatConversation.objects.create(
            conversation_type=CHAT_CONVERSATION_TYPE_GROUP,
            title='جروب متابعة العجوزات',
            created_by=self.design_user,
            created_by_key=chat_user_key(self.design_user),
            created_by_name=self.design_user.real_name,
            auto_alert_topics=['shortages'],
        )
        ChatMembership.objects.create(
            conversation=group_sub,
            user=self.design_user,
            user_key=chat_user_key(self.design_user),
            user_name=self.design_user.real_name,
            is_admin=True,
        )
        ChatMembership.objects.create(
            conversation=group_sub,
            user=self.qc_user,
            user_key=chat_user_key(self.qc_user),
            user_name=self.qc_user.real_name,
            is_admin=False,
        )

        group_unsub = ChatConversation.objects.create(
            conversation_type=CHAT_CONVERSATION_TYPE_GROUP,
            title='جروب عام',
            created_by=self.design_user,
            created_by_key=chat_user_key(self.design_user),
            created_by_name=self.design_user.real_name,
            auto_alert_topics=['low_stock'],
        )
        direct_conv = ChatConversation.objects.create(
            conversation_type=CHAT_CONVERSATION_TYPE_DIRECT,
            direct_key='direct:a::b',
            auto_alert_topics=['shortages'],  # يجب تجاهل المحادثات المباشرة دائماً
        )

        created_ids = emit_chat_bot_alert(
            'shortages',
            'تنبيه عجز 12 قطعة في الفرز لموديل MOD-501',
            model_item=self.model,
        )
        self.assertEqual(len(created_ids), 1)
        self.assertEqual(ChatMessage.objects.filter(conversation=group_sub).count(), 1)
        self.assertEqual(ChatMessage.objects.filter(conversation=group_unsub).count(), 0)
        self.assertEqual(ChatMessage.objects.filter(conversation=direct_conv).count(), 0)

        bot_msg = ChatMessage.objects.get(pk=created_ids[0])
        self.assertEqual(bot_msg.sender_key, CHAT_SYSTEM_BOT_KEY)
        self.assertEqual(bot_msg.sender_name, CHAT_SYSTEM_BOT_NAME)
        self.assertIsNotNone(bot_msg.attached_model_snapshot)
        self.assertEqual(bot_msg.attached_model_snapshot['model_code'], 'MOD-501')

        # PATCH /api/chat/conversations/<id>/bot-alerts/ — admin succeeds, non-admin gets 403
        non_admin_client = _client_for(self.qc_user)
        denied_res = non_admin_client.patch(
            f'/api/chat/conversations/{group_sub.id}/bot-alerts/',
            {'auto_alert_topics': ['shortages', 'stage_ready']},
            format='json',
        )
        self.assertEqual(denied_res.status_code, status.HTTP_403_FORBIDDEN)

        admin_client = _client_for(self.design_user)
        ok_res = admin_client.patch(
            f'/api/chat/conversations/{group_sub.id}/bot-alerts/',
            {'auto_alert_topics': ['shortages', 'stage_ready', 'invalid_topic']},
            format='json',
        )
        self.assertEqual(ok_res.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_res.data['auto_alert_topics'], ['shortages', 'stage_ready'])

        # Direct chat PATCH rejected with 400
        sudo_client = _client_for(self.sudo_user)
        dir_res = sudo_client.patch(
            f'/api/chat/conversations/{direct_conv.id}/bot-alerts/',
            {'auto_alert_topics': ['shortages']},
            format='json',
        )
        self.assertEqual(dir_res.status_code, status.HTTP_400_BAD_REQUEST)

    # -----------------------------------------------------------------------
    # 3) ModelChatterNote (GET/POST /api/models/<id>/chatter/) + Sudo compat
    # -----------------------------------------------------------------------
    def test_model_chatter_merges_timeline_and_supports_sudo(self):
        ModelTimeline.objects.create(
            model=self.model,
            stage='في القص',
            title='بداية القص',
            notes='تم صرف القماش',
            user='أحمد المصمم',
        )

        # Regular operational user posts a note
        design_client = _client_for(self.design_user)
        post_res = design_client.post(
            f'/api/models/{self.model.client_id}/chatter/',
            {
                'body': 'يرجى مراجعة طباعة الظهر @qc1',
                'mentioned_user_keys': [chat_user_key(self.qc_user)],
            },
            format='json',
        )
        self.assertEqual(post_res.status_code, status.HTTP_201_CREATED, post_res.data)
        self.assertEqual(post_res.data['entry_type'], 'note')
        self.assertEqual(post_res.data['author_name'], 'أحمد المصمم')
        self.assertTrue(AuditLog.objects.filter(target_name='MOD-501').exists())

        # Sudo posts a note (safe_actor_profile must not crash with FK error!)
        sudo_client = _client_for(self.sudo_user)
        sudo_res = sudo_client.post(
            f'/api/models/{self.model.client_id}/chatter/',
            {'body': 'ملاحظة متابعة من الإدارة العليا'},
            format='json',
        )
        self.assertEqual(sudo_res.status_code, status.HTTP_201_CREATED, sudo_res.data)
        self.assertEqual(ModelChatterNote.objects.filter(model_item=self.model).count(), 2)

        # GET all vs notes vs system
        all_res = design_client.get(f'/api/models/{self.model.client_id}/chatter/')
        self.assertEqual(all_res.status_code, status.HTTP_200_OK)
        self.assertEqual(all_res.data['notes_count'], 2)
        self.assertGreaterEqual(all_res.data['system_count'], 1)
        entry_types = {item['entry_type'] for item in all_res.data['items']}
        self.assertEqual(entry_types, {'note', 'system'})

        notes_only = design_client.get(f'/api/models/{self.model.client_id}/chatter/?filter=notes')
        self.assertEqual(len(notes_only.data['items']), 2)
        self.assertTrue(all(i['entry_type'] == 'note' for i in notes_only.data['items']))

        sys_only = design_client.get(f'/api/models/{self.model.client_id}/chatter/?filter=system')
        self.assertTrue(all(i['entry_type'] == 'system' for i in sys_only.data['items']))

        # Accounting-only user cannot access model chatter (403)
        cust_client = _client_for(self.cust_user)
        forb_res = cust_client.get(f'/api/models/{self.model.client_id}/chatter/')
        self.assertEqual(forb_res.status_code, status.HTTP_403_FORBIDDEN)

    # -----------------------------------------------------------------------
    # 4) Workshop Evaluations: Custom Criteria for Printing vs Sewing
    # -----------------------------------------------------------------------
    def test_workshop_evaluations_custom_criteria_printing_vs_sewing(self):
        print_shop = Workshop.objects.create(name='مطبعة الألوان', workshop_type='printing')
        sew_shop = Workshop.objects.create(name='ورشة النصر للمكن', workshop_type='sewing')

        today = date.today()
        p_disp = PrintDispatch.objects.create(
            model=self.model,
            print_house=print_shop.name,
            workshop=print_shop,
            piece_type='shirt',
            pieces_count=100,
            received_pieces=95,
            expected_delivery_date=today - timedelta(days=2),
            received_date=today,  # متأخرة يومين
            status='تم الاستلام',
        )
        s_disp = SewingDispatch.objects.create(
            model=self.model,
            workshop_name=sew_shop.name,
            workshop=sew_shop,
            piece_type='shirt',
            pieces_count=95,
            received_pieces=95,
            expected_delivery_date=today,
            received_date=today,  # في الموعد
            status='تم الاستلام',
        )
        QCRecord.objects.create(
            model=self.model,
            stage='after_print',
            part_type='shirt',
            color_name='أسود',
            size='4',
            counted_pieces=90,
            defect_pieces=5,
            checked_by='محمود',
        )

        qc_client = _client_for(self.qc_user)

        # Printing evaluation: 4 printing criteria (NO finishing_quality!)
        p_res = qc_client.post(
            '/api/workshop-evaluations/',
            {
                'workshop_id': print_shop.client_id,
                'workshop_name': print_shop.name,
                'stage': 'printing',
                'model_id': self.model.client_id,
                'print_dispatch_id': p_disp.client_id,
                'criteria_scores': {
                    'print_quality': 5,
                    'color_accuracy': 4,
                    'placement_accuracy': 5,
                    'delivery_timeliness': 2,
                    'finishing_quality': 1,  # يجب تجاهلها تماماً للمطابع!
                },
                'notes': 'طباعة ممتازة مع تأخير تسليم',
            },
            format='json',
        )
        self.assertEqual(p_res.status_code, status.HTTP_201_CREATED, p_res.data)
        self.assertEqual(
            set(p_res.data['criteria_scores'].keys()),
            {'print_quality', 'color_accuracy', 'placement_accuracy', 'delivery_timeliness'},
        )
        self.assertNotIn('finishing_quality', p_res.data['criteria_scores'])
        self.assertEqual(p_res.data['overall_score'], 4.0)  # (5+4+5+2)/4 = 4.0

        # Sewing evaluation: cleaned criteria (no overlock_cleanliness / size_compliance)
        # Passing legacy extra keys in payload must still succeed without error.
        s_res = qc_client.post(
            '/api/workshop-evaluations/',
            {
                'workshop_id': sew_shop.client_id,
                'workshop_name': sew_shop.name,
                'stage': 'sewing',
                'model_id': self.model.client_id,
                'sewing_dispatch_id': s_disp.client_id,
                'criteria_scores': {
                    'sewing_quality': 5,
                    'overlock_cleanliness': 4,
                    'size_compliance': 5,
                    'delivery_timeliness': 5,
                },
                'notes': 'خياطة ممتازة',
            },
            format='json',
        )
        self.assertEqual(s_res.status_code, status.HTTP_201_CREATED, s_res.data)
        self.assertEqual(
            set(s_res.data['criteria_scores'].keys()),
            {'sewing_quality', 'delivery_timeliness'},
        )
        self.assertNotIn('overlock_cleanliness', s_res.data['criteria_scores'])
        self.assertNotIn('size_compliance', s_res.data['criteria_scores'])
        self.assertEqual(s_res.data['overall_score'], 5.0)  # (5+5)/2 = 5.0

        # Report verification: criteria_averages + delay_percent + shortage_defect_percent
        report = get_workshop_evaluations_report(category='all')
        self.assertIn('printing', report['criteria_definitions'])
        self.assertIn('sewing', report['criteria_definitions'])
        printing_keys = [c['key'] for c in report['criteria_definitions']['printing']]
        self.assertNotIn('finishing_quality', printing_keys)
        sewing_keys = [c['key'] for c in report['criteria_definitions']['sewing']]
        self.assertNotIn('overlock_cleanliness', sewing_keys)
        self.assertNotIn('size_compliance', sewing_keys)

        by_name = {w['workshop_name']: w for w in report['workshops']}
        p_row = by_name['مطبعة الألوان']
        self.assertEqual(p_row['criteria_averages']['print_quality'], 5.0)
        self.assertEqual(p_row['criteria_averages']['color_accuracy'], 4.0)
        self.assertEqual(p_row['criteria_averages']['placement_accuracy'], 5.0)
        self.assertEqual(p_row['criteria_averages']['delivery_timeliness'], 2.0)
        self.assertEqual(p_row['delay_percent'], 100.0)
        self.assertEqual(p_row['shortage_pieces'], 5)
        self.assertEqual(p_row['defect_pieces'], 5)
        self.assertEqual(p_row['shortage_defect_percent'], 10.0)  # (5+5)/100 = 10%

        s_row = by_name['ورشة النصر للمكن']
        self.assertEqual(s_row['criteria_averages']['sewing_quality'], 5.0)
        self.assertEqual(s_row['criteria_averages']['delivery_timeliness'], 5.0)
        self.assertEqual(s_row['delay_percent'], 0.0)

    # -----------------------------------------------------------------------
    # 5) Duplicate Model (POST /api/models/<id>/duplicate/)
    # -----------------------------------------------------------------------
    def test_duplicate_model_copies_plan_with_zero_issued_and_untouched_warehouse(self):
        # Add production records on source model that MUST NOT be copied
        CuttingRecord.objects.create(
            model=self.model,
            spread_number=1,
            part_type='shirt',
            spreader_name='فراش 1',
            cutter_name='مقصدار 1',
            layers_count=10,
            pieces_per_layer=10,
            pieces_count=100,
        )
        QCRecord.objects.create(
            model=self.model,
            stage='before_print',
            part_type='shirt',
            color_name='أسود',
            size='4',
            counted_pieces=98,
            defect_pieces=2,
            checked_by='فاحص',
        )

        fabric_qty_before = float(self.fabric_color.quantity)
        acc_stock_before = Decimal(self.accessory.current_stock)
        fab_tx_before = FabricTransaction.objects.count()
        acc_tx_before = AccessoryTransaction.objects.count()

        # Non-design user (QC) cannot duplicate (403)
        qc_client = _client_for(self.qc_user)
        forb = qc_client.post(
            f'/api/models/{self.model.client_id}/duplicate/',
            {'new_model_code': 'MOD-501-COPY'},
            format='json',
        )
        self.assertEqual(forb.status_code, status.HTTP_403_FORBIDDEN)

        # Design user duplicates cleanly
        design_client = _client_for(self.design_user)
        res = design_client.post(
            f'/api/models/{self.model.client_id}/duplicate/',
            {
                'new_model_code': 'MOD-501-V2',
                'copy_fabrics': True,
                'copy_accessories': True,
                'copy_sizes': True,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(res.data['model_code'], 'MOD-501-V2')
        self.assertEqual(res.data['status'], 'مرحلة التصميم')
        self.assertEqual(res.data['copied_fabrics_count'], 1)
        self.assertEqual(res.data['copied_accessories_count'], 1)

        new_model = ModelItem.objects.get(model_code='MOD-501-V2')
        self.assertEqual(new_model.factory_id, self.factory_brand.id)
        self.assertEqual(new_model.size_category_id, 'size-kids-1')
        self.assertEqual(new_model.garment_composition, 'two_pieces')
        self.assertEqual(new_model.total_cut_pieces, 0)

        # Planned fabrics copied
        new_reqs = list(ModelRequirement.objects.filter(model=new_model))
        self.assertEqual(len(new_reqs), 1)
        self.assertEqual(new_reqs[0].planned_quantity, 45.0)

        # Planned accessories copied with is_issued=False and issued_quantity=0
        new_accs = list(ModelAccessory.objects.filter(model=new_model))
        self.assertEqual(len(new_accs), 1)
        self.assertFalse(new_accs[0].is_issued)
        self.assertEqual(new_accs[0].issued_quantity, Decimal('0'))
        self.assertEqual(new_accs[0].planned_quantity, Decimal('200.000'))
        self.assertEqual(new_accs[0].issued_to, '')

        # Production records NOT copied
        self.assertEqual(CuttingRecord.objects.filter(model=new_model).count(), 0)
        self.assertEqual(QCRecord.objects.filter(model=new_model).count(), 0)

        # Warehouse stocks and transactions 100% UNTOUCHED!
        self.fabric_color.refresh_from_db()
        self.accessory.refresh_from_db()
        self.assertEqual(float(self.fabric_color.quantity), fabric_qty_before)
        self.assertEqual(Decimal(self.accessory.current_stock), acc_stock_before)
        self.assertEqual(FabricTransaction.objects.count(), fab_tx_before)
        self.assertEqual(AccessoryTransaction.objects.count(), acc_tx_before)

        # AuditLog created
        self.assertTrue(AuditLog.objects.filter(target_name='MOD-501-V2').exists())

        # Duplicate code rejected with 400
        dup_again = design_client.post(
            f'/api/models/{self.model.client_id}/duplicate/',
            {'new_model_code': 'MOD-501-V2'},
            format='json',
        )
        self.assertEqual(dup_again.status_code, status.HTTP_400_BAD_REQUEST)
