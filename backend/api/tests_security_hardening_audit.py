"""
اختبارات أمنية شاملة للتحقق من إغلاق جميع الثغرات وتغطية سجل المراقبة (AuditLog)
الموثّقة في SECURITY_AND_AUDIT_REPORT.md:
  - C-01..C-03 (الحرجة)
  - H-01..H-10 (العالية)
  - M-01..M-07 (المتوسطة)
  - تغطية AuditLog للشات، وفشل تسجيل الدخول، والمكافآت، والأقسام.
"""

from datetime import date, time
from decimal import Decimal
import io
import zipfile
from unittest.mock import MagicMock, patch

from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from openpyxl import load_workbook
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient

from .hr_employee_io import _read_xlsx_rows, build_employee_import_template_xlsx
from .models import (
    AuditLog,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    Customer,
    DozenProductionRun,
    Fabric,
    FabricColor,
    FactoryBrand,
    FinishedGoodsStock,
    HRAttendanceSettings,
    HRBonusPlan,
    HRDirectBonus,
    HREmployee,
    HRJobTitle,
    HRLoan,
    HRPenalty,
    Invoice,
    InvoiceItem,
    ModelItem,
    ModelStageRollbackLog,
    ModelTimeline,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    RANK_LEVEL_TWO,
    Role,
    UserProfile,
    chat_user_key,
)
from .serializers import FinishedGoodsStockSerializer, get_ext_id
from .services import ensure_initial_seed
from .storage_r2 import (
    delete_chat_media_object,
    delete_object_by_key,
    normalize_image_field,
    process_chat_audio,
    reset_client,
)
from .views_common import can_edit_department_prices, can_view_department_prices

R2_TEST_SETTINGS = {
    'R2_ACCOUNT_ID': 'test-account',
    'R2_ACCESS_KEY_ID': 'test-key',
    'R2_SECRET_ACCESS_KEY': 'test-secret',
    'R2_BUCKET_NAME': 'test-bucket',
    'R2_PUBLIC_BASE_URL': 'https://cdn.example.com',
    'R2_ENDPOINT_URL': 'https://test-account.r2.cloudflarestorage.com',
    'R2_REGION': 'auto',
}


def _make_png_bytes():
    buf = io.BytesIO()
    Image.new('RGB', (16, 16), (40, 120, 200)).save(buf, format='PNG')
    return buf.getvalue()


def _client_for(profile: UserProfile) -> APIClient:
    cli = APIClient()
    cli.credentials(HTTP_AUTHORIZATION=f'Bearer {profile.auth_token}')
    return cli


class SecurityHardeningAndAuditTests(TestCase):
    def setUp(self):
        ensure_initial_seed()
        reset_client()

        self.sudo = UserProfile.objects.get(username__iexact='sudo')
        self.sudo.auth_token = 'tok-sec-sudo'
        self.sudo.set_password('SudoPass123')
        self.sudo.save()

        self.job = HRJobTitle.objects.create(title='خياط أول', department='sewing')
        HRAttendanceSettings.objects.get_or_create(
            pk=1,
            defaults={'official_start_time': time(8, 30), 'official_end_time': time(17, 30)},
        )

        # Rank 1 top manager with full HR & audit
        self.role_top = Role.objects.create(
            name='مدير أعلى أمن',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={
                'can_manage_hr': True,
                'hr_payroll': True,
                'hr_loans': True,
                'hr_penalties': True,
                'hr_employees': True,
                'view_audit_logs': True,
                'design_view': True,
                'design_edit': True,
                'dozens_packing': True,
                'accounting_customers': True,
                'accounting_invoices': True,
                'manage_permissions': True,
            },
        )
        self.top_user = UserProfile.objects.create(
            username='sec_top',
            real_name='مدير عام الأمان',
            role=self.role_top,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-sec-top',
            is_active=True,
        )
        self.top_user.set_password('TopPass123')
        self.top_user.save()

        # HR attendance-only user (NO hr_payroll, NO models)
        self.role_hr_att = Role.objects.create(
            name='موظف حضور فقط',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'hr_attendance': True, 'hr_employees': True},
        )
        self.hr_att_user = UserProfile.objects.create(
            username='sec_hr_att',
            real_name='حضور فقط',
            role=self.role_hr_att,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-sec-hr-att',
            is_active=True,
        )
        self.hr_att_user.set_password('AttPass123')
        self.hr_att_user.save()

        # Rank 2 user with hr_payroll + view_audit_logs (no prices, no accounting)
        self.role_rank2 = Role.objects.create(
            name='مشرف رتبة ثانية',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={
                'hr_payroll': True,
                'hr_loans': True,
                'hr_penalties': True,
                'view_audit_logs': True,
                'design_view': True,
                'model_stage_rollback': True,
            },
        )
        self.rank2_user = UserProfile.objects.create(
            username='sec_rank2',
            real_name='مشرف رتبة 2',
            role=self.role_rank2,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-sec-rank2',
            is_active=True,
        )
        self.rank2_user.set_password('Rank2Pass123')
        self.rank2_user.save()

        # Rank 3 user with view_audit_logs ONLY (no salaries, no prices, no accounting)
        self.role_audit_only = Role.objects.create(
            name='مراجع سجلات فقط',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={
                'view_audit_logs': True,
                'hr_loans': True,
                'hr_penalties': True,
                'accounting_invoices': True,
                'accounting_customers': True,
                'dozens_packing': True,
            },
        )
        self.audit_only_user = UserProfile.objects.create(
            username='sec_audit_only',
            real_name='مراجع سجلات',
            role=self.role_audit_only,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-sec-audit-only',
            is_active=True,
        )
        self.audit_only_user.set_password('AuditPass123')
        self.audit_only_user.save()

        # Employees across ranks
        self.emp_rank1 = HREmployee.objects.create(
            name='المدير التنفيذي الخاص',
            employee_code='R1-9001',
            job=self.job,
            monthly_salary=25000,
            rank_level=RANK_LEVEL_ONE,
        )
        self.emp_rank3 = HREmployee.objects.create(
            name='عامل خط الإنتاج',
            employee_code='R3-3001',
            job=self.job,
            monthly_salary=4500,
            rank_level=RANK_LEVEL_THREE,
        )

    # ------------------------------------------------------------------
    # C-01: CanManageHR SAFE_METHODS payroll bypass closed
    # ------------------------------------------------------------------
    def test_c01_hr_attendance_only_blocked_from_payroll_and_direct_bonuses(self):
        att_cli = _client_for(self.hr_att_user)
        for url in (
            '/api/hr-payroll-snapshots/preview/?month=2026-10',
            '/api/hr-payroll-snapshots/for-month/?month=2026-10',
            '/api/hr-payroll-snapshots/',
            '/api/hr-direct-bonuses/',
        ):
            res = att_cli.get(url)
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN, f'Expected 403 on {url}')

        # Authorized hr_payroll user still gets 200
        r2_cli = _client_for(self.rank2_user)
        self.assertEqual(
            r2_cli.get('/api/hr-payroll-snapshots/preview/?month=2026-10').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            r2_cli.get('/api/hr-direct-bonuses/').status_code,
            status.HTTP_200_OK,
        )

    # ------------------------------------------------------------------
    # C-02 & C-03: Local chat media auth/membership + R2 key prefix protection
    # ------------------------------------------------------------------
    def test_c02_c03_local_media_auth_and_storage_key_protection(self):
        top_cli = _client_for(self.top_user)
        r2_cli = _client_for(self.rank2_user)
        outsider_cli = _client_for(self.hr_att_user)
        sudo_cli = _client_for(self.sudo)

        conv_res = top_cli.post(
            '/api/chat/conversations/',
            {'conversation_type': 'direct', 'target_user_id': chat_user_key(self.rank2_user)},
            format='json',
        )
        self.assertEqual(conv_res.status_code, status.HTTP_201_CREATED)
        conv_id = conv_res.data['id']

        # Upload real PNG image locally (without R2 config)
        png_file = SimpleUploadedFile('chat_pic.png', _make_png_bytes(), content_type='image/png')
        up_res = top_cli.post(
            '/api/chat/upload-media/',
            {'file': png_file, 'media_type': 'image'},
            format='multipart',
        )
        self.assertEqual(up_res.status_code, status.HTTP_201_CREATED)
        media_url = up_res.data['media_url']
        media_key = up_res.data['media_storage_key']

        # Attach to message
        msg_res = top_cli.post(
            f'/api/chat/conversations/{conv_id}/messages/',
            {
                'message_type': 'image',
                'media_url': media_url,
                'media_storage_key': media_key,
            },
            format='json',
        )
        self.assertEqual(msg_res.status_code, status.HTTP_201_CREATED)
        msg_id = msg_res.data['id']

        # C-02: Unauthenticated -> 403/401
        anon = APIClient()
        self.assertIn(anon.get(media_url).status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        # Outsider -> 403
        self.assertEqual(outsider_cli.get(media_url).status_code, status.HTTP_403_FORBIDDEN)

        # Member -> 200
        ok_resp = r2_cli.get(media_url)
        self.assertEqual(ok_resp.status_code, status.HTTP_200_OK)
        ok_resp.close()

        # After soft delete: member gets 403, Sudo still gets 200
        self.assertEqual(top_cli.delete(f'/api/chat/messages/{msg_id}/').status_code, status.HTTP_200_OK)
        self.assertEqual(r2_cli.get(media_url).status_code, status.HTTP_403_FORBIDDEN)
        sudo_resp = sudo_cli.get(media_url)
        self.assertEqual(sudo_resp.status_code, status.HTTP_200_OK)
        sudo_resp.close()

        # C-03: Reject forged media_storage_key & untrusted media_url
        for bad_key in ('models/secret.jpg', 'avatars/boss.jpg', '../chat_images/x.jpg', 'settings/logo.png'):
            bad_res = top_cli.post(
                f'/api/chat/conversations/{conv_id}/messages/',
                {
                    'message_type': 'image',
                    'media_url': media_url,
                    'media_storage_key': bad_key,
                },
                format='json',
            )
            self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST, f'Should reject {bad_key}')

        for bad_url in ('https://evil.example/track.png', 'javascript:alert(1)'):
            bad_url_res = top_cli.post(
                f'/api/chat/conversations/{conv_id}/messages/',
                {
                    'message_type': 'image',
                    'media_url': bad_url,
                    'media_storage_key': media_key,
                },
                format='json',
            )
            self.assertEqual(bad_url_res.status_code, status.HTTP_400_BAD_REQUEST, f'Should reject {bad_url}')

        # C-03: delete_chat_media_object / delete_object_by_key must NEVER delete non-chat R2 keys
        with override_settings(**R2_TEST_SETTINGS):
            mock_s3 = MagicMock()
            with patch('api.storage_r2.get_client', return_value=mock_s3):
                self.assertFalse(delete_chat_media_object('models/prod-101.jpg'))
                self.assertFalse(delete_object_by_key('avatars/admin.jpg'))
                self.assertFalse(delete_chat_media_object('settings/logo.png'))
                mock_s3.delete_object.assert_not_called()

    # ------------------------------------------------------------------
    # H-01 & H-02: X-Audit-Section spoofing blocked, HRBonus masking,
    #              Search-Oracle protection, and HR rank isolation in AuditLog
    # ------------------------------------------------------------------
    def test_h01_h02_audit_section_spoofing_masking_search_oracle_and_rank_isolation(self):
        top_cli = _client_for(self.top_user)
        audit_only_cli = _client_for(self.audit_only_user)

        # H-01: Attempting to spoof X-Audit-Section='عام' while creating a loan
        loan_res = top_cli.post(
            '/api/hr-loans/',
            {
                'employee_id': get_ext_id(self.emp_rank3),
                'amount': 3333,
                'installments_count': 3,
                'date': '2026-10-05',
                'notes': 'سلفة اختبار أمني',
            },
            format='json',
            HTTP_X_AUDIT_SECTION='عام',
        )
        self.assertEqual(loan_res.status_code, status.HTTP_201_CREATED)
        loan_log = AuditLog.objects.filter(target_name=self.emp_rank3.name).order_by('-id').first()
        self.assertIsNotNone(loan_log)
        self.assertEqual(loan_log.section, 'الموارد البشرية')

        # H-02: HRBonusPlan and HRDirectBonus logged under 'الموارد البشرية' and masked for non-payroll
        plan_res = top_cli.post(
            '/api/hr-bonus-plans/',
            {'name': 'حافز انتظام سري', 'bonus_type': 'fixed', 'value': 777},
            format='json',
        )
        self.assertEqual(plan_res.status_code, status.HTTP_201_CREATED)
        plan_log = AuditLog.objects.filter(target_name__icontains='حافز انتظام سري').order_by('-id').first()
        self.assertIsNotNone(plan_log)
        self.assertEqual(plan_log.section, 'الموارد البشرية')

        bonus_res = top_cli.post(
            '/api/hr-direct-bonuses/',
            {'employee_id': get_ext_id(self.emp_rank3), 'amount': 888, 'date': '2026-10-10', 'reason': 'مكافأة خاصة'},
            format='json',
        )
        self.assertEqual(bonus_res.status_code, status.HTTP_201_CREATED)
        bonus_log = AuditLog.objects.filter(details__icontains='مكافأة فورية').order_by('-id').first()
        self.assertIsNotNone(bonus_log)
        self.assertEqual(bonus_log.section, 'الموارد البشرية')

        # Non-payroll viewer sees masked value/amount in AuditLog
        list_res = audit_only_cli.get('/api/audit-logs/?page_size=100')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        rows = list_res.data['results'] if isinstance(list_res.data, dict) else list_res.data
        bonus_row = next((r for r in rows if r['id'] == get_ext_id(bonus_log)), None)
        self.assertIsNotNone(bonus_row)
        self.assertNotIn('888', str(bonus_row))

        # H-02: Search-Oracle blocked for unauthorized user probing hidden HR/bonus/salary numbers
        probe_res = audit_only_cli.get('/api/audit-logs/?search=888')
        self.assertEqual(probe_res.status_code, status.HTTP_200_OK)
        probe_rows = probe_res.data['results'] if isinstance(probe_res.data, dict) else probe_res.data
        self.assertEqual(len(probe_rows), 0)

        # H-02: Rank 3/2 viewer cannot see HR AuditLog entries about Rank 1 employee
        top_cli.patch(
            f'/api/hr-employees/{get_ext_id(self.emp_rank1)}/',
            {'monthly_salary': 29999},
            format='json',
        )
        r1_audit = audit_only_cli.get('/api/audit-logs/?page_size=100')
        r1_rows = r1_audit.data['results'] if isinstance(r1_audit.data, dict) else r1_audit.data
        self.assertFalse(
            any(self.emp_rank1.name in (r.get('targetName', '') + r.get('details', '')) for r in r1_rows)
        )

    # ------------------------------------------------------------------
    # H-03: Cost sanitization in chatter() & model-stage-rollbacks
    # ------------------------------------------------------------------
    def test_h03_chatter_and_rollback_sanitize_costs_for_non_price_viewers(self):
        model = ModelItem.objects.create(model_code='SEC-COST-1', status='في المطابع')
        ModelTimeline.objects.create(
            model=model,
            stage='في المطابع',
            title='إرسال للمطبعة',
            notes='تم الإرسال',
            details={'phase_type': 'print_dispatch', 'cost_per_piece': 42.5, 'total_cost': 4250.0},
        )
        ModelStageRollbackLog.objects.create(
            model_item=model,
            model_code=model.model_code,
            from_stage='printing',
            to_stage='cutting',
            reason='تصحيح',
            performed_by='مدير',
            deleted_records_snapshot={
                'print_dispatches': [{'id': 'p1', 'print_house': 'مطبعة النور', 'cost_per_piece': 42.5}],
                'sewing_dispatches': [{'id': 's1', 'workshop_name': 'ورشة أ', 'cost_per_piece': 30.0, 'total_cost': 3000.0}],
            },
        )

        # Rank 2 user has design_view + model_stage_rollback, but NO price permissions
        r2_cli = _client_for(self.rank2_user)
        chat_res = r2_cli.get(f'/api/models/{get_ext_id(model)}/chatter/')
        self.assertEqual(chat_res.status_code, status.HTTP_200_OK)
        sys_items = [i for i in chat_res.data['items'] if i['entry_type'] == 'system']
        self.assertTrue(len(sys_items) >= 1)
        self.assertNotIn('cost_per_piece', sys_items[0]['details'])
        self.assertNotIn('total_cost', sys_items[0]['details'])

        rb_res = r2_cli.get('/api/model-stage-rollbacks/')
        self.assertEqual(rb_res.status_code, status.HTTP_200_OK)
        snap = rb_res.data[0]['deleted_records_snapshot']
        self.assertNotIn('cost_per_piece', snap['print_dispatches'][0])
        self.assertNotIn('cost_per_piece', snap['sewing_dispatches'][0])
        self.assertNotIn('total_cost', snap['sewing_dispatches'][0])

        # Sudo still sees full cost details
        sudo_cli = _client_for(self.sudo)
        sudo_chat = sudo_cli.get(f'/api/models/{get_ext_id(model)}/chatter/')
        sudo_sys = [i for i in sudo_chat.data['items'] if i['entry_type'] == 'system']
        self.assertEqual(sudo_sys[0]['details']['cost_per_piece'], 42.5)

    # ------------------------------------------------------------------
    # H-04, H-06, M-03: Chat model_card permission, bot-alerts permission,
    #                   ex-creator takeover blocked, and typing membership check
    # ------------------------------------------------------------------
    def test_h04_h06_m03_chat_authorization_ex_creator_and_typing_isolation(self):
        hr_cli = _client_for(self.hr_att_user)
        r2_cli = _client_for(self.rank2_user)
        top_cli = _client_for(self.top_user)
        model = ModelItem.objects.create(model_code='SEC-MOD-77', status='في القص')

        # H-04: HR-only user cannot create group subscribed to low_stock/shortages
        bad_grp = hr_cli.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': 'جروب غير مصرح',
                'member_ids': [chat_user_key(self.rank2_user)],
                'auto_alert_topics': ['low_stock'],
            },
            format='json',
        )
        self.assertEqual(bad_grp.status_code, status.HTTP_403_FORBIDDEN)

        # HR-only user creates normal group (no bot topics) -> allowed
        grp_res = hr_cli.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': 'جروب فريق',
                'member_ids': [chat_user_key(self.rank2_user)],
            },
            format='json',
        )
        self.assertEqual(grp_res.status_code, status.HTTP_201_CREATED)
        grp_id = grp_res.data['id']

        # H-04: HR-only user cannot attach model_card -> 403
        mc_denied = hr_cli.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'model_card', 'attached_model_id': get_ext_id(model)},
            format='json',
        )
        self.assertEqual(mc_denied.status_code, status.HTTP_403_FORBIDDEN)

        # H-04: HR-only user cannot enable bot-alerts -> 403
        bot_denied = hr_cli.patch(
            f'/api/chat/conversations/{grp_id}/bot-alerts/',
            {'auto_alert_topics': ['shortages']},
            format='json',
        )
        self.assertEqual(bot_denied.status_code, status.HTTP_403_FORBIDDEN)

        # M-03: Non-member cannot inject typing indicator -> 403
        typing_denied = top_cli.post(
            '/api/chat/typing/',
            {'conversation_id': grp_id, 'mode': 'typing'},
            format='json',
        )
        self.assertEqual(typing_denied.status_code, status.HTTP_403_FORBIDDEN)

        # H-06: Creator leaves group -> can NO LONGER add members, kick members, or patch bot-alerts
        leave_res = hr_cli.post(f'/api/chat/conversations/{grp_id}/leave/', format='json')
        self.assertEqual(leave_res.status_code, status.HTTP_200_OK)

        readd_res = hr_cli.post(
            f'/api/chat/conversations/{grp_id}/members/',
            {'user_id': chat_user_key(self.hr_att_user)},
            format='json',
        )
        self.assertEqual(readd_res.status_code, status.HTTP_403_FORBIDDEN)

        kick_res = hr_cli.post(
            f'/api/chat/conversations/{grp_id}/remove-member/',
            {'user_id': chat_user_key(self.rank2_user)},
            format='json',
        )
        self.assertEqual(kick_res.status_code, status.HTTP_403_FORBIDDEN)

        # Verify Rank 2 (now promoted to admin) still works
        self.assertEqual(
            r2_cli.patch(f'/api/chat/conversations/{grp_id}/', {'title': 'جروب محدث'}, format='json').status_code,
            status.HTTP_200_OK,
        )

    # ------------------------------------------------------------------
    # H-05: HRPenalty/HRLoan client_id tier isolation & payroll lock rank check
    # ------------------------------------------------------------------
    def test_h05_hr_client_id_tier_isolation_and_payroll_lock_rank_restriction(self):
        top_cli = _client_for(self.top_user)
        r3_cli = _client_for(self.audit_only_user)
        r2_cli = _client_for(self.rank2_user)

        # Create Rank 1 penalty & loan with known client_ids
        HRPenalty.objects.create(
            client_id='pen-rank1-secret',
            employee=self.emp_rank1,
            date=date(2026, 10, 4),
            penalty_type='days',
            value=2.0,
            reason='جزاء سري مستوى 1',
        )
        HRLoan.objects.create(
            client_id='loan-rank1-secret',
            employee=self.emp_rank1,
            date=date(2026, 10, 4),
            amount=9000.0,
            total_amount=9000.0,
            notes='سلفة سرية مستوى 1',
        )

        # Rank 3 user tries to probe Rank 1 client_ids via create -> 403
        pen_probe = r3_cli.post(
            '/api/hr-penalties/',
            {
                'client_id': 'pen-rank1-secret',
                'employee_id': get_ext_id(self.emp_rank3),
                'date': '2026-10-04',
                'penalty_type': 'days',
                'value': 1,
            },
            format='json',
        )
        self.assertEqual(pen_probe.status_code, status.HTTP_403_FORBIDDEN)

        loan_probe = r3_cli.post(
            '/api/hr-loans/',
            {
                'client_id': 'loan-rank1-secret',
                'employee_id': get_ext_id(self.emp_rank3),
                'date': '2026-10-04',
                'amount': 100,
            },
            format='json',
        )
        self.assertEqual(loan_probe.status_code, status.HTTP_403_FORBIDDEN)

        # Rank 2 user with hr_payroll cannot lock payroll -> 403; Rank 1 succeeds -> 201
        r2_lock = r2_cli.post('/api/hr-payroll-snapshots/lock/', {'month': '2026-10'}, format='json')
        self.assertEqual(r2_lock.status_code, status.HTTP_403_FORBIDDEN)
        r1_lock = top_cli.post('/api/hr-payroll-snapshots/lock/', {'month': '2026-10'}, format='json')
        self.assertEqual(r1_lock.status_code, status.HTTP_201_CREATED)

        # Rank 2 cannot unlock -> 403
        r2_unlock = r2_cli.post('/api/hr-payroll-snapshots/unlock/', {'month': '2026-10'}, format='json')
        self.assertEqual(r2_unlock.status_code, status.HTTP_403_FORBIDDEN)

    # ------------------------------------------------------------------
    # H-07 & H-08: Audio Magic Bytes, URL validation, ZIP Bomb & Formula Injection
    # ------------------------------------------------------------------
    def test_h07_h08_audio_magic_bytes_image_url_zip_bomb_and_formula_injection(self):
        # H-07: Audio Magic Bytes
        with self.assertRaises(ValidationError):
            process_chat_audio(b'<html><script>alert(1)</script></html>', 'evil.webm', 'audio/webm')

        data, ct, ext = process_chat_audio(b'\x1a\x45\xdf\xa3valid-webm', 'ok.webm', 'audio/webm')
        self.assertEqual(ext, 'webm')
        self.assertEqual(ct, 'audio/webm')

        data_ogg, _, ext_ogg = process_chat_audio(b'OggSvalid-ogg-audio', 'ok.ogg', 'audio/ogg')
        self.assertEqual(ext_ogg, 'ogg')

        # H-07: normalize_image_field rejects javascript: and allows https/emoji
        with self.assertRaises(ValidationError):
            normalize_image_field('javascript:alert(1)', 'models')
        self.assertEqual(normalize_image_field('https://cdn.example.com/a.jpg', 'models'), 'https://cdn.example.com/a.jpg')
        self.assertEqual(normalize_image_field('🏭', 'settings'), '🏭')

        # H-08: ZIP Bomb rejected by _read_xlsx_rows (>25MB uncompressed)
        bomb_buf = io.BytesIO()
        with zipfile.ZipFile(bomb_buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr('xl/worksheets/sheet1.xml', b'0' * (26 * 1024 * 1024))
        with self.assertRaises(ValueError):
            _read_xlsx_rows(bomb_buf.getvalue())

        # H-08: Formula injection neutralized in employee import template
        evil_job = HRJobTitle.objects.create(title='=HYPERLINK("http://evil")', department='sewing')
        xlsx_bytes = build_employee_import_template_xlsx([evil_job], viewer_rank=RANK_LEVEL_ONE)
        wb = load_workbook(io.BytesIO(xlsx_bytes))
        ws_lists = wb['Lists']
        val = ws_lists.cell(row=2, column=1).value
        self.assertTrue(str(val).startswith("'="), f'Expected formula neutralization, got: {val}')
        wb.close()

    # ------------------------------------------------------------------
    # H-09, M-01, M-02, M-04, M-05, M-06, M-07 & Chat/Login AuditLog coverage
    # ------------------------------------------------------------------
    def test_h09_token_rotation_on_password_change(self):
        old_token = self.hr_att_user.auth_token
        cli = _client_for(self.hr_att_user)
        res = cli.post(
            '/api/auth/update_profile/',
            {'current_password': 'AttPass123', 'new_password': 'NewStrongPass99'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        new_token = res.data.get('token')
        self.assertTrue(new_token)
        self.assertNotEqual(new_token, old_token)

        # Old token must fail immediately
        old_cli = APIClient()
        old_cli.credentials(HTTP_AUTHORIZATION=f'Bearer {old_token}')
        self.assertEqual(old_cli.get('/api/auth/me/').status_code, status.HTTP_401_UNAUTHORIZED)

        # New token works immediately
        new_cli = APIClient()
        new_cli.credentials(HTTP_AUTHORIZATION=f'Bearer {new_token}')
        self.assertEqual(new_cli.get('/api/auth/me/').status_code, status.HTTP_200_OK)

    def test_m01_dozens_direct_crud_blocked(self):
        cli = _client_for(self.top_user)
        model = ModelItem.objects.create(model_code='DZ-SEC-1', status='جاهز للدَست')
        run = DozenProductionRun.objects.create(model=model)

        self.assertEqual(cli.post('/api/dozens/', {'model': model.id}, format='json').status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        self.assertEqual(cli.patch(f'/api/dozens/{run.id}/', {'expected_pieces': 999}, format='json').status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        self.assertEqual(cli.delete(f'/api/dozens/{run.id}/').status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

    def test_m02_sales_return_cannot_lower_discount_without_top_permission(self):
        model = ModelItem.objects.create(model_code='RET-SEC-1', status='مخزن الإنتاج التام')
        FinishedGoodsStock.objects.create(
            model=model,
            total_received_pieces=100,
            total_sold_pieces=20,
            unit_price=Decimal('100.00'),
        )
        customer = Customer.objects.create(name='عميل خصم 15%', discount_percentage=Decimal('15.00'))
        inv = Invoice.objects.create(
            invoice_number=1001,
            customer=customer,
            invoice_date=date(2026, 10, 1),
            subtotal=Decimal('2000.00'),
            discount_percentage=Decimal('15.00'),
            discount_amount=Decimal('300.00'),
            total_amount=Decimal('1700.00'),
            total_items_count=1,
            total_pieces_count=20,
        )
        InvoiceItem.objects.create(
            invoice=inv,
            line_number=1,
            model_item=model,
            model_code=model.model_code,
            description='موديل اختبار',
            quantity_pieces=20,
            unit_price=Decimal('100.00'),
            line_total=Decimal('2000.00'),
        )

        # Accounting user without manage_permissions cannot set discount_percentage=0 -> 403
        acc_cli = _client_for(self.audit_only_user)
        bad_ret = acc_cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': get_ext_id(customer),
                'discount_percentage': 0,
                'items': [{'model_id': get_ext_id(model), 'quantity_pieces': 2}],
            },
            format='json',
        )
        self.assertEqual(bad_ret.status_code, status.HTTP_403_FORBIDDEN)

        # Without discount override -> server applies original 15% automatically -> 201
        ok_ret = acc_cli.post(
            '/api/accounting/returns/',
            {
                'customer_id': get_ext_id(customer),
                'items': [{'model_id': get_ext_id(model), 'quantity_pieces': 2}],
            },
            format='json',
        )
        self.assertEqual(ok_ret.status_code, status.HTTP_201_CREATED)
        self.assertEqual(float(ok_ret.data['discount_percentage']), 15.0)

    def test_m04_m05_m06_m07_and_chat_login_audit_coverage(self):
        # M-04: client-action rejects 'custom' and unlisted section
        r2_cli = _client_for(self.rank2_user)
        self.assertEqual(
            r2_cli.post(
                '/api/audit-logs/client-action/',
                {'section': 'التصميم', 'action_type': 'custom', 'details': 'محاولة تزوير'},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            r2_cli.post(
                '/api/audit-logs/client-action/',
                {'section': 'قسم_وهمي_غير_معتمد', 'action_type': 'print', 'details': 'طباعة وهمية'},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # M-06: Unified login error message + failed login AuditLog (never storing password)
        anon = APIClient()
        secret_attempt_pw = 'WrongSecretPW_999'
        r_no_user = anon.post('/api/auth/login/', {'username': 'no_such_user_xyz', 'password': secret_attempt_pw}, format='json')
        r_bad_pw = anon.post('/api/auth/login/', {'username': self.hr_att_user.username, 'password': secret_attempt_pw}, format='json')
        self.assertEqual(r_no_user.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(r_bad_pw.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(r_no_user.data['detail'], r_bad_pw.data['detail'])

        failed_logs = AuditLog.objects.filter(action_type='login_failed')
        self.assertGreaterEqual(failed_logs.count(), 2)
        for fl in failed_logs:
            self.assertNotIn(secret_attempt_pw, fl.details)

        # M-07: Fail-Closed helpers when profile is None
        self.assertFalse(can_edit_department_prices(None, 'edit_fabric_prices'))
        self.assertFalse(can_view_department_prices(None, 'view_fabric_prices'))
        fg_model = ModelItem.objects.create(model_code='FG-FC-1', status='مخزن الإنتاج التام')
        fg_stock = FinishedGoodsStock.objects.create(model=fg_model, unit_price=Decimal('150.00'))
        fg_data = FinishedGoodsStockSerializer(fg_stock).data
        self.assertIsNone(fg_data['unit_price'])
        self.assertFalse(fg_data['can_view_prices'])

        # Chat AuditLog coverage: group create, title edit, soft delete, Sudo hard delete (visible to Sudo via M-05!)
        top_cli = _client_for(self.top_user)
        sudo_cli = _client_for(self.sudo)

        grp = top_cli.post(
            '/api/chat/conversations/',
            {
                'conversation_type': 'group',
                'title': 'جروب تدقيق الشات',
                'member_ids': [chat_user_key(self.rank2_user)],
            },
            format='json',
        )
        self.assertEqual(grp.status_code, status.HTTP_201_CREATED)
        grp_id = grp.data['id']
        self.assertTrue(
            AuditLog.objects.filter(section='الرسائل والشات', action_type='create', target_name='جروب تدقيق الشات').exists()
        )

        secret_chat_body = 'محتوى_رسالة_خاصة_لا_يسجل_في_التدقيق_7711'
        m1 = top_cli.post(
            f'/api/chat/conversations/{grp_id}/messages/',
            {'message_type': 'text', 'content': secret_chat_body},
            format='json',
        )
        self.assertEqual(m1.status_code, status.HTTP_201_CREATED)
        m1_id = m1.data['id']

        # Soft delete logged without leaking message body
        self.assertEqual(top_cli.delete(f'/api/chat/messages/{m1_id}/').status_code, status.HTTP_200_OK)
        soft_log = AuditLog.objects.filter(section='الرسائل والشات', action_type='delete', details__icontains=f'#{m1_id}').first()
        self.assertIsNotNone(soft_log)
        self.assertNotIn(secret_chat_body, soft_log.details)

        # Sudo hard delete logged & visible to Sudo via AuditLogViewSet (M-05), hidden from regular users
        self.assertEqual(sudo_cli.delete(f'/api/chat/messages/{m1_id}/?hard_delete=true').status_code, status.HTTP_200_OK)
        hard_log = AuditLog.objects.filter(section='الرسائل والشات', action_type='chat_hard_delete', details__icontains=f'#{m1_id}').first()
        self.assertIsNotNone(hard_log)
        self.assertNotIn(secret_chat_body, hard_log.details)

        sudo_logs_res = sudo_cli.get('/api/audit-logs/?page_size=100')
        sudo_ids = {r['id'] for r in (sudo_logs_res.data['results'] if isinstance(sudo_logs_res.data, dict) else sudo_logs_res.data)}
        self.assertIn(get_ext_id(hard_log), sudo_ids)

        reg_logs_res = top_cli.get('/api/audit-logs/?page_size=100')
        reg_ids = {r['id'] for r in (reg_logs_res.data['results'] if isinstance(reg_logs_res.data, dict) else reg_logs_res.data)}
        self.assertNotIn(get_ext_id(hard_log), reg_ids)
