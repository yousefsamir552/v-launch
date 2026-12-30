from django.test import TestCase
from rest_framework.test import APIClient

from .models import ModelItem, PrintDispatch, Role, UserProfile


class ProfileAndPrintOverLimitTests(TestCase):
    def setUp(self):
        self.role = Role.objects.create(
            name='مشرف إنتاج',
            permissions_json={
                'printing_view': True,
                'printing_edit': True,
                'qc_view': True,
                'qc_edit': True,
            },
        )
        self.user = UserProfile(
            username='emp_profile',
            real_name='أحمد محمد',
            phone='01011111111',
            role=self.role,
            role_title=self.role.name,
            auth_token='tok-emp-profile-123',
            is_active=True,
        )
        self.user.set_password('oldpass123')
        self.user.save()

        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok-emp-profile-123')

    def test_update_profile_allows_safe_fields_and_password_change(self):
        res = self.client.post(
            '/api/auth/update_profile/',
            {
                'real_name': 'أحمد علي',
                'phone': '01099999999',
                'avatar': 'https://cdn.example.com/avatars/emp.jpg',
                'current_password': 'oldpass123',
                'new_password': 'newpass456',
            },
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['user']['real_name'], 'أحمد علي')
        self.assertEqual(res.data['user']['phone'], '01099999999')
        self.assertEqual(res.data['user']['avatar'], 'https://cdn.example.com/avatars/emp.jpg')

        self.user.refresh_from_db()
        self.assertEqual(self.user.real_name, 'أحمد علي')
        self.assertEqual(self.user.phone, '01099999999')
        self.assertEqual(self.user.avatar, 'https://cdn.example.com/avatars/emp.jpg')
        self.assertTrue(self.user.check_password('newpass456'))
        self.assertFalse(self.user.check_password('oldpass123'))

    def test_update_profile_rejects_wrong_current_password(self):
        res = self.client.post(
            '/api/auth/update_profile/',
            {
                'current_password': 'wrong',
                'new_password': 'newpass456',
            },
            format='json',
        )
        self.assertEqual(res.status_code, 400)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('oldpass123'))

    def test_update_profile_blocks_privilege_escalation_fields(self):
        for forbidden_payload in (
            {'is_sudo': True},
            {'rank_level': 0},
            {'role': 'مدير عام المصنع'},
            {'permissions': {'manage_permissions': True}},
            {'is_active': False},
        ):
            res = self.client.post('/api/auth/update_profile/', forbidden_payload, format='json')
            self.assertEqual(res.status_code, 403, f'Expected 403 for {forbidden_payload}')
        self.user.refresh_from_db()
        self.assertFalse(self.user.is_sudo)
        self.assertTrue(self.user.is_active)

    def test_update_profile_requires_authentication(self):
        anon = APIClient()
        res = anon.post('/api/auth/update_profile/', {'real_name': 'Hacker'}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_print_dispatch_over_limit_rejected_by_default_and_allowed_with_flag(self):
        model = ModelItem.objects.create(
            model_code='M-OVER-1',
            status='في المطابع',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'printing', 'pants': 'cutting'},
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            cut_pants_pieces=100,
        )

        # Without allow_over_limit -> rejected (400)
        res_denied = self.client.post(
            '/api/dispatches/',
            {
                'model_id': str(model.id),
                'shop_name': 'مطبعة النور',
                'pieces_count': 120,
                'piece_type': 'shirt',
            },
            format='json',
        )
        self.assertEqual(res_denied.status_code, 400)
        self.assertEqual(PrintDispatch.objects.filter(model=model).count(), 0)

        # With allow_over_limit=True -> accepted (201)
        res_allowed = self.client.post(
            '/api/dispatches/',
            {
                'model_id': str(model.id),
                'shop_name': 'مطبعة النور',
                'pieces_count': 120,
                'piece_type': 'shirt',
                'allow_over_limit': True,
            },
            format='json',
        )
        self.assertEqual(res_allowed.status_code, 201)
        self.assertEqual(PrintDispatch.objects.filter(model=model, pieces_count=120).count(), 1)

    def test_update_profile_avatar_and_real_name_bumps_state_cache_version(self):
        from .cache_version import get_cache_version, reset_cache_versions

        reset_cache_versions()
        manager = UserProfile.objects.create(
            username='mgr_avatar_cache',
            real_name='مدير المراقبة',
            is_sudo=True,
            rank_level=0,
            is_active=True,
            auth_token='tok-mgr-avatar-cache',
        )
        mgr_client = APIClient()
        mgr_client.credentials(HTTP_AUTHORIZATION=f'Bearer {manager.auth_token}')

        # 1) Manager fetches /api/state/ and caches ETag
        st1 = mgr_client.get('/api/state/')
        self.assertEqual(st1.status_code, 200)
        etag1 = st1.get('ETag')
        self.assertTrue(etag1)

        # Conditional GET returns 304 before profile update
        st_304 = mgr_client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(st_304.status_code, 304)

        ver_before = get_cache_version('state')

        # 2) Employee updates avatar -> must bump state cache version and bust 304 for other users
        upd_avatar = self.client.post(
            '/api/auth/update_profile/',
            {'avatar': '/media/avatars/2026/12/new_emp_avatar.png'},
            format='json',
        )
        self.assertEqual(upd_avatar.status_code, 200)
        ver_after_avatar = get_cache_version('state')
        self.assertGreater(ver_after_avatar, ver_before)

        st2 = mgr_client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(st2.status_code, 200)
        users_list = st2.data.get('users', [])
        emp_row = next((u for u in users_list if u.get('username') == 'emp_profile'), None)
        self.assertIsNotNone(emp_row)
        self.assertEqual(emp_row['avatar'], '/media/avatars/2026/12/new_emp_avatar.png')

        etag2 = st2.get('ETag')
        self.assertNotEqual(etag1, etag2)

        # 3) Employee updates real_name -> must also bump state cache version immediately
        upd_name = self.client.post(
            '/api/auth/update_profile/',
            {'real_name': 'أحمد محمد المعدّل'},
            format='json',
        )
        self.assertEqual(upd_name.status_code, 200)
        self.assertGreater(get_cache_version('state'), ver_after_avatar)

        st3 = mgr_client.get('/api/state/', HTTP_IF_NONE_MATCH=etag2)
        self.assertEqual(st3.status_code, 200)
        emp_row3 = next((u for u in st3.data.get('users', []) if u.get('username') == 'emp_profile'), None)
        self.assertIsNotNone(emp_row3)
        self.assertEqual(emp_row3['real_name'], 'أحمد محمد المعدّل')
