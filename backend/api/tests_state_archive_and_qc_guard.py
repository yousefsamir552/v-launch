"""اختبارات نافذة الـ 30 يوماً لـ /api/state/ + نقطة /api/state/archived/ مع ETag/304،
وحماية متطلبات مراحل الفرز (validate_qc_stage_progression) ضد تسجيل عد بدون إرسالية مطبعة/مكن.
"""
from datetime import date, timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .cache_version import reset_cache_versions
from .models import (
    AssemblyStageRecord,
    CuttingRecord,
    DozenProductionRun,
    FinishingRecord,
    ModelAccessory,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelSecondaryRequirement,
    PackagingRequirement,
    PrintDispatch,
    QCRecord,
    RANK_LEVEL_ONE,
    RANK_LEVEL_TWO,
    Role,
    SewingDispatch,
    UserProfile,
    WorkshopEvaluation,
)
from .models_tasks import DelegatedTask


class StateActiveWindowAndArchiveTests(TestCase):
    def setUp(self):
        reset_cache_versions()
        self.admin_role = Role.objects.create(
            name='مدير نظام أرشيف',
            permissions_json={
                'design_view': True,
                'cutting_view': True,
                'printing_view': True,
                'qc_view': True,
                'sewing_view': True,
                'assembly_packaging_view': True,
                'tracking_view': True,
                'reports_view': True,
            },
            rank_level=RANK_LEVEL_ONE,
        )
        self.admin_user = UserProfile(
            username='archive_admin',
            real_name='مدير أرشيف',
            role=self.admin_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-archive-admin-1',
            is_active=True,
        )
        self.admin_user.set_password('pass123')
        self.admin_user.save()

        self.fabric_only_role = Role.objects.create(
            name='أمين قماش فقط',
            permissions_json={'fabric_warehouse_view': True},
            rank_level=RANK_LEVEL_TWO,
        )
        self.fabric_user = UserProfile(
            username='fabric_only_user',
            real_name='أمين قماش',
            role=self.fabric_only_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-fabric-only-1',
            is_active=True,
        )
        self.fabric_user.set_password('pass123')
        self.fabric_user.save()

        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.admin_user.auth_token}')

        old_dt = timezone.now() - timedelta(days=45)

        # 1) موديل مكتمل وأقدم من 30 يوماً بدون أي تشغيلات مفتوحة -> يجب أن يذهب للأرشيف
        self.archived_model = ModelItem.objects.create(
            model_code='ARC-OLD-1',
            model_type='أولادي',
            status='مخزن الإنتاج التام',
            total_cut_pieces=100,
        )
        ModelItem.objects.filter(pk=self.archived_model.pk).update(
            created_at=old_dt, updated_at=old_dt
        )
        CuttingRecord.objects.create(
            model=self.archived_model, cutter_name='قصاص', pieces_count=100
        )
        QCRecord.objects.create(
            model=self.archived_model,
            stage='before_print',
            part_type='shirt',
            color_name='أسود',
            size='4',
            counted_pieces=98,
            defect_pieces=2,
            checked_by='جودة',
        )
        pd_arc = PrintDispatch.objects.create(
            model=self.archived_model,
            print_house='مطبعة هاني',
            piece_type='shirt',
            pieces_count=98,
            received_pieces=98,
            status='تم الاستلام بالمصنع',
        )
        sd_arc = SewingDispatch.objects.create(
            model=self.archived_model,
            workshop_name='ورشة المكن 1',
            piece_type='shirt',
            pieces_count=98,
            received_pieces=98,
            expected_delivery_date=date.today() - timedelta(days=40),
            status='تم الاستلام',
        )
        fin_arc = FinishingRecord.objects.create(
            model=self.archived_model,
            part_type='shirt',
            vendor_name='تشطيب 1',
            actual_exit_date=date.today() - timedelta(days=38),
        )
        AssemblyStageRecord.objects.create(
            model=self.archived_model,
            stage='packaging',
            actual_exit_date=date.today() - timedelta(days=37),
        )
        PackagingRequirement.objects.create(model=self.archived_model)
        ModelSecondaryRequirement.objects.create(model=self.archived_model)
        ModelAccessory.objects.create(
            model=self.archived_model, accessory_name='زرار قديم', planned_quantity=100
        )
        WorkshopEvaluation.objects.create(
            model=self.archived_model,
            workshop_name='مطبعة هاني',
            stage='printing',
            print_dispatch=pd_arc,
            sewing_dispatch=sd_arc,
            finishing_record=fin_arc,
        )

        # 2) موديل مكتمل حديثاً (خلال آخر 30 يوماً) -> يبقى في النافذة النشطة
        self.recent_completed = ModelItem.objects.create(
            model_code='HOT-RECENT-1',
            model_type='بناتي',
            status='مكتمل الإنتاج',
            total_cut_pieces=50,
        )

        # 3) موديل غير مكتمل حتى لو أقدم من 30 يوماً -> يبقى في النافذة النشطة
        self.old_active = ModelItem.objects.create(
            model_code='HOT-ACTIVE-OLD',
            model_type='أولادي',
            status='في قسم المكن',
            total_cut_pieces=80,
        )
        ModelItem.objects.filter(pk=self.old_active.pk).update(
            created_at=old_dt, updated_at=old_dt
        )

        # 4) موديل مكتمل أقدم من 30 يوماً لكن له إرسالية مكن مفتوحة لم تُستلم -> يبقى في النافذة النشطة
        self.old_with_open_sewing = ModelItem.objects.create(
            model_code='HOT-OPEN-SEW',
            model_type='أولادي',
            status='مخزن الإنتاج التام',
            total_cut_pieces=60,
        )
        ModelItem.objects.filter(pk=self.old_with_open_sewing.pk).update(
            created_at=old_dt, updated_at=old_dt
        )
        SewingDispatch.objects.create(
            model=self.old_with_open_sewing,
            workshop_name='ورشة معلّقة',
            piece_type='shirt',
            pieces_count=60,
            expected_delivery_date=date.today(),
            status='في ورشة المكن',
        )

        # 5) موديل مكتمل أقدم من 30 يوماً لكن له تشغيل دست غير مكتمل -> يبقى في النافذة النشطة
        self.old_with_open_dozen = ModelItem.objects.create(
            model_code='HOT-OPEN-DOZEN',
            model_type='أولادي',
            status='مخزن الإنتاج التام',
            total_cut_pieces=40,
        )
        ModelItem.objects.filter(pk=self.old_with_open_dozen.pk).update(
            created_at=old_dt, updated_at=old_dt
        )
        DozenProductionRun.objects.create(
            model=self.old_with_open_dozen, actual_pieces=40, completed_at=None
        )

        # 6) موديل مكتمل أقدم من 30 يوماً لكن له مهمة حاجزة نشطة -> يبقى في النافذة النشطة
        self.old_with_blocking_task = ModelItem.objects.create(
            model_code='HOT-OPEN-TASK',
            model_type='أولادي',
            status='مخزن الإنتاج التام',
            total_cut_pieces=30,
        )
        ModelItem.objects.filter(pk=self.old_with_blocking_task.pk).update(
            created_at=old_dt, updated_at=old_dt
        )
        DelegatedTask.objects.create(
            title='مراجعة عجز أرشيفي',
            created_by=self.admin_user,
            assignee=self.admin_user,
            linked_model=self.old_with_blocking_task,
            blocks_model_progression=True,
            blocked_stage_code='dozens',
            status='open',
        )

    def test_state_excludes_old_completed_models_and_returns_archived_count(self):
        res = self.client.get('/api/state/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        data = res.json()

        hot_codes = {m['model_code'] for m in data['models']}
        self.assertNotIn('ARC-OLD-1', hot_codes)
        self.assertIn('HOT-RECENT-1', hot_codes)
        self.assertIn('HOT-ACTIVE-OLD', hot_codes)
        self.assertIn('HOT-OPEN-SEW', hot_codes)
        self.assertIn('HOT-OPEN-DOZEN', hot_codes)
        self.assertIn('HOT-OPEN-TASK', hot_codes)

        self.assertEqual(data['archivedModelsCount'], 1)
        self.assertEqual(data['archivedWindowDays'], 30)

        # جميع الجداول التابعة للموديل المؤرشف يجب أن تكون مستبعدة من /api/state/
        arc_id = self.archived_model.client_id
        for key in (
            'cuttingRecords',
            'qcRecords',
            'printDispatches',
            'sewingDispatches',
            'finishingRecords',
            'assemblyStageRecords',
            'packagingRequirements',
            'modelSecondaryRequirements',
            'accessories',
            'workshopEvaluations',
        ):
            ids_for_arc = [r for r in data[key] if r.get('model_id') == arc_id]
            self.assertEqual(ids_for_arc, [], f'Expected {key} to exclude archived model')

        # تمرير ?include_archived=1 يعيد كل الموديلات بما فيها المؤرشفة
        res_all = self.client.get('/api/state/?include_archived=1')
        self.assertEqual(res_all.status_code, status.HTTP_200_OK)
        all_codes = {m['model_code'] for m in res_all.json()['models']}
        self.assertIn('ARC-OLD-1', all_codes)
        self.assertEqual(res_all.json()['archivedModelsCount'], 0)

    def test_archived_endpoint_returns_only_archived_models_with_etag_304_and_rbac(self):
        res1 = self.client.get('/api/state/archived/')
        self.assertEqual(res1.status_code, status.HTTP_200_OK)
        self.assertIn('ETag', res1)
        etag = res1['ETag']

        data = res1.json()
        archived_codes = [m['model_code'] for m in data['models']]
        self.assertEqual(archived_codes, ['ARC-OLD-1'])
        self.assertEqual(data['archivedModelsCount'], 1)
        self.assertEqual(data['archivedWindowDays'], 30)

        arc_id = self.archived_model.client_id
        for key in (
            'cuttingRecords',
            'qcRecords',
            'printDispatches',
            'sewingDispatches',
            'finishingRecords',
            'assemblyStageRecords',
            'packagingRequirements',
            'modelSecondaryRequirements',
            'accessories',
            'workshopEvaluations',
        ):
            self.assertTrue(
                any(r.get('model_id') == arc_id for r in data[key]),
                f'Expected {key} in /api/state/archived/ to contain archived model records',
            )

        # دعم ETag / 304 Not Modified (بما في ذلك لاحقة ;gzip)
        res_304 = self.client.get('/api/state/archived/', HTTP_IF_NONE_MATCH=etag)
        self.assertEqual(res_304.status_code, status.HTTP_304_NOT_MODIFIED)

        gzip_etag = etag[:-1] + ';gzip"'
        res_304_gz = self.client.get('/api/state/archived/', HTTP_IF_NONE_MATCH=gzip_etag)
        self.assertEqual(res_304_gz.status_code, status.HTTP_304_NOT_MODIFIED)

        # تحقق من احترام صلاحيات الأقسام (أمين مخزن قماش فقط لا يرى الموديلات المؤرشفة)
        fabric_client = APIClient()
        fabric_client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.fabric_user.auth_token}')
        res_fab = fabric_client.get('/api/state/archived/')
        self.assertEqual(res_fab.status_code, status.HTTP_200_OK)
        self.assertEqual(res_fab.json()['models'], [])
        self.assertEqual(res_fab.json()['archivedModelsCount'], 0)


class QCStagePrerequisiteGuardTests(TestCase):
    def setUp(self):
        self.qc_role = Role.objects.create(
            name='مراقب جودة صارم',
            permissions_json={'qc_view': True, 'qc_edit': True},
            rank_level=RANK_LEVEL_TWO,
        )
        self.qc_user = UserProfile(
            username='qc_guard_user',
            real_name='مراقب الجودة',
            role=self.qc_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-qc-guard-1',
            is_active=True,
        )
        self.qc_user.set_password('pass123')
        self.qc_user.save()
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.qc_user.auth_token}')

    def test_legacy_after_print_rejected_without_print_dispatch_and_allowed_with_one(self):
        model = ModelItem.objects.create(
            model_code='GUARD-PR-1',
            status='العد بعد الطباعة',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'qc_after_print', 'pants': 'qc_after_print'},
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            cut_pants_pieces=100,
        )

        # بدون إرسالية مطبعة -> مرفوض بـ 400 ورسالة عربية واضحة
        res_reject = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'part_type': 'shirt',
                'matrix_entries': [
                    {'part_type': 'shirt', 'color_name': 'أسود', 'size': '4', 'good_qty': 95, 'defect_qty': 5}
                ],
            },
            format='json',
        )
        self.assertEqual(res_reject.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('المطبعة', str(res_reject.data.get('detail', '')))

        # إنشاء إرسالية مطبعة للتيشرت فقط -> التيشرت يُقبل والبنطلون يظل مرفوضاً!
        PrintDispatch.objects.create(
            model=model,
            print_house='مطبعة هاني',
            piece_type='shirt',
            pieces_count=100,
            received_pieces=100,
            status='تم الاستلام بالمصنع',
        )

        res_ok_shirt = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'part_type': 'shirt',
                'matrix_entries': [
                    {'part_type': 'shirt', 'color_name': 'أسود', 'size': '4', 'good_qty': 95, 'defect_qty': 5}
                ],
            },
            format='json',
        )
        self.assertEqual(res_ok_shirt.status_code, status.HTTP_200_OK, res_ok_shirt.data)

        res_reject_pants = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'part_type': 'pants',
                'matrix_entries': [
                    {'part_type': 'pants', 'color_name': 'أسود', 'size': '4', 'good_qty': 95, 'defect_qty': 0}
                ],
            },
            format='json',
        )
        self.assertEqual(res_reject_pants.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('بنطلون', str(res_reject_pants.data.get('detail', '')))

    def test_legacy_after_sewing_rejected_without_sewing_dispatch_and_allowed_with_one(self):
        model = ModelItem.objects.create(
            model_code='GUARD-SEW-1',
            status='العد بعد المكن',
            garment_composition='two_pieces',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'qc_after_sewing', 'pants': 'qc_after_sewing'},
            total_cut_pieces=100,
            cut_shirt_pieces=100,
            cut_pants_pieces=100,
        )

        # بدون إرسالية مكن للبنطلون (حتى لو part_stages مرقّى!) -> مرفوض
        res_reject = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_sewing',
                'part_type': 'pants',
                'counted_pieces': 90,
                'defect_pieces': 2,
                'color_name': 'كحلي',
                'size': '6',
            },
            format='json',
        )
        self.assertEqual(res_reject.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('المكن', str(res_reject.data.get('detail', '')))

        # إنشاء إرسالية مكن للتيشرت فقط -> التيشرت يُقبل والبنطلون يظل مرفوضاً
        SewingDispatch.objects.create(
            model=model,
            workshop_name='ورشة النصر',
            piece_type='shirt',
            pieces_count=100,
            received_pieces=100,
            expected_delivery_date=date.today(),
            status='تم الاستلام',
        )

        res_ok_shirt = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_sewing',
                'part_type': 'shirt',
                'counted_pieces': 96,
                'defect_pieces': 4,
                'color_name': 'كحلي',
                'size': '6',
            },
            format='json',
        )
        self.assertEqual(res_ok_shirt.status_code, status.HTTP_200_OK, res_ok_shirt.data)

        res_still_reject_pants = self.client.post(
            f'/api/models/{model.client_id}/record_qc_count/',
            {
                'stage': 'after_sewing',
                'part_type': 'pants',
                'counted_pieces': 90,
                'defect_pieces': 2,
                'color_name': 'كحلي',
                'size': '6',
            },
            format='json',
        )
        self.assertEqual(res_still_reject_pants.status_code, status.HTTP_400_BAD_REQUEST)

    def test_custom_routing_after_print_and_after_sewing_require_dispatches(self):
        model = ModelItem.objects.create(
            model_code='GUARD-CUST-1',
            status='في التشغيل',
            routing_mode='custom',
            total_cut_pieces=120,
        )
        grp = ModelRoutingGroup.objects.create(
            model_item=model, name='تيشيرت', garment_type='shirt', sort_order=1
        )
        chest = ModelRoutingPiece.objects.create(
            model_item=model, group=grp, name='صدر', sort_order=1, current_step_index=4
        )
        ModelRoutingStep.objects.create(piece=chest, step_index=1, stage_key='cutting', cycle_number=1)
        ModelRoutingStep.objects.create(piece=chest, step_index=2, stage_key='qc_before_print', cycle_number=1)
        ModelRoutingStep.objects.create(piece=chest, step_index=3, stage_key='printing', cycle_number=1)
        ModelRoutingStep.objects.create(piece=chest, step_index=4, stage_key='qc_after_print', cycle_number=1)
        ModelRoutingStep.objects.create(piece=chest, step_index=5, stage_key='sewing', cycle_number=1)
        ModelRoutingStep.objects.create(piece=chest, step_index=6, stage_key='qc_after_sewing', cycle_number=1)

        # رفض العد بعد الطباعة بدون PrintDispatch
        res_no_print = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'routing_piece_id': chest.pk,
                'routing_step_index': 4,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': '4', 'good_qty': 118, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(res_no_print.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('المطبعة', str(res_no_print.data.get('detail', '')))

        # بعد تسجيل PrintDispatch -> يقبل العد بعد الطباعة
        PrintDispatch.objects.create(
            model=model,
            print_house='مطبعة هاني',
            routing_piece=chest,
            routing_step_index=3,
            cycle_number=1,
            pieces_count=120,
            received_pieces=120,
            status='تم الاستلام بالمصنع',
        )
        res_ok_print = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_print',
                'routing_piece_id': chest.pk,
                'routing_step_index': 4,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': '4', 'good_qty': 118, 'defect_qty': 2}
                ],
            },
            format='json',
        )
        self.assertEqual(res_ok_print.status_code, status.HTTP_200_OK, res_ok_print.data)

        # ترقية خطوة الصدر إلى qc_after_sewing بدون SewingDispatch -> مرفوض
        chest.current_step_index = 6
        chest.save(update_fields=['current_step_index'])
        res_no_sew = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_sewing',
                'routing_piece_id': chest.pk,
                'routing_step_index': 6,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': '4', 'good_qty': 115, 'defect_qty': 3}
                ],
            },
            format='json',
        )
        self.assertEqual(res_no_sew.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('المكن', str(res_no_sew.data.get('detail', '')))

        # بعد تسجيل SewingDispatch للمجموعة -> يُقبل العد بعد المكن
        SewingDispatch.objects.create(
            model=model,
            workshop_name='ورشة الفجر',
            routing_group=grp,
            pieces_count=118,
            received_pieces=118,
            expected_delivery_date=date.today(),
            status='تم الاستلام',
        )
        res_ok_sew = self.client.post(
            '/api/qc-records/save_matrix/',
            {
                'model_id': model.client_id,
                'stage': 'after_sewing',
                'routing_piece_id': chest.pk,
                'routing_step_index': 6,
                'matrix_entries': [
                    {'color_name': 'أبيض', 'size': '4', 'good_qty': 115, 'defect_qty': 3}
                ],
            },
            format='json',
        )
        self.assertEqual(res_ok_sew.status_code, status.HTTP_200_OK, res_ok_sew.data)
