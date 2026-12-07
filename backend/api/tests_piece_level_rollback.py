from datetime import date, timedelta

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    AssemblyStageRecord,
    AuditLog,
    CuttingRecord,
    ModelItem,
    ModelRoutingGroup,
    ModelRoutingPiece,
    ModelRoutingStep,
    ModelStageRollbackLog,
    PrintDispatch,
    QCRecord,
    Role,
    SewingDispatch,
    UserProfile,
)
from .services_routing import save_model_routing


def _linear_layout(stage_keys):
    nodes = [
        {'id': f'n{idx + 1}', 'stage_key': sk, 'x': idx * 140, 'y': 80}
        for idx, sk in enumerate(stage_keys)
    ]
    edges = [
        {'id': f'e{idx + 1}', 'from': f'n{idx + 1}', 'to': f'n{idx + 2}', 'is_loop': False, 'loop_count': 0}
        for idx in range(len(stage_keys) - 1)
    ]
    return {'nodes': nodes, 'edges': edges}


class PieceLevelRollbackAndLiveTrackerTests(TestCase):
    def setUp(self):
        self.future_date = (date.today() + timedelta(days=5)).isoformat()

        self.rollback_role = Role.objects.create(
            name='مدير تراجع قطع',
            permissions_json={
                'design': True,
                'cutting': True,
                'qc': True,
                'printing': True,
                'sewing': True,
                'models_tracking': True,
                'reports': True,
                'model_stage_rollback': True,
            },
        )
        self.rollback_user = UserProfile(
            username='piece_rb_mgr',
            real_name='مدير التشغيل',
            role=self.rollback_role,
            role_title=self.rollback_role.name,
            auth_token='tok-piece-rb-mgr-1',
            is_active=True,
            is_sudo=False,
        )
        self.rollback_user.set_password('pass1234')
        self.rollback_user.save()

        self.sudo_user = UserProfile(
            username='sudo',
            real_name='Sudo Admin',
            role=self.rollback_role,
            role_title='Sudo',
            auth_token='tok-piece-rb-sudo-9',
            is_active=True,
            is_sudo=True,
        )
        self.sudo_user.set_password('sudo1234')
        self.sudo_user.save()

        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.rollback_user.auth_token}')

        self.sudo_client = APIClient()
        self.sudo_client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.sudo_user.auth_token}')

    def _create_custom_tshirt_3_pieces_model(self, code='RT-PIECE-RB-01'):
        """
        موديل خط سير ديناميكي يحتوي على مجموعة «جروب التيشيرت» وبداخلها 3 قطع:
        - الجيب: cutting -> qc_before_print -> printing -> qc_after_print -> sewing
        - الكم: cutting -> qc_before_print -> printing -> qc_after_print -> sewing
        - الصدر: cutting -> qc_before_print -> sewing
        """
        model = ModelItem.objects.create(
            model_code=code,
            model_type='أولادي',
            status='في القص',
            target_cut_quantity=100,
            total_cut_pieces=100,
            garment_composition='shirt_only',
            garment_parts=['shirt'],
        )
        save_model_routing(
            model,
            {
                'groups': [
                    {'temp_id': 'g-tshirt', 'name': 'جروب التيشيرت', 'garment_type': 'shirt', 'sort_order': 0},
                ],
                'pieces': [
                    {
                        'name': 'الجيب',
                        'group_temp_id': 'g-tshirt',
                        'sort_order': 0,
                        'canvas_layout': _linear_layout(
                            ['cutting', 'qc_before_print', 'printing', 'qc_after_print', 'sewing']
                        ),
                    },
                    {
                        'name': 'الكم',
                        'group_temp_id': 'g-tshirt',
                        'sort_order': 1,
                        'canvas_layout': _linear_layout(
                            ['cutting', 'qc_before_print', 'printing', 'qc_after_print', 'sewing']
                        ),
                    },
                    {
                        'name': 'الصدر',
                        'group_temp_id': 'g-tshirt',
                        'sort_order': 2,
                        'canvas_layout': _linear_layout(
                            ['cutting', 'qc_before_print', 'sewing']
                        ),
                    },
                ],
            },
        )
        grp = ModelRoutingGroup.objects.get(model_item=model, name='جروب التيشيرت')
        pocket = ModelRoutingPiece.objects.get(model_item=model, name='الجيب')
        sleeve = ModelRoutingPiece.objects.get(model_item=model, name='الكم')
        chest = ModelRoutingPiece.objects.get(model_item=model, name='الصدر')

        CuttingRecord.objects.create(
            model=model,
            spread_number=1,
            part_type='shirt',
            routing_group=grp,
            cutter_name='قصاص 1',
            spreader_name='فراش 1',
            pieces_count=100,
            layers_count=20,
            pieces_per_layer=5,
        )
        return model, grp, pocket, sleeve, chest

    def test_custom_single_piece_rollback_leaves_sibling_pieces_untouched(self):
        model, grp, pocket, sleeve, chest = self._create_custom_tshirt_3_pieces_model()

        # الجيب في خطوة 4 (qc_after_print) مع سجل QC قبل الطباعة + إرسالية مطبعة
        pocket.current_step_index = 4
        pocket.save(update_fields=['current_step_index'])
        # الكم في خطوة 3 (printing) مع سجل QC قبل الطباعة + إرسالية مطبعة مفتوحة
        sleeve.current_step_index = 3
        sleeve.save(update_fields=['current_step_index'])
        # الصدر في خطوة 3 (sewing) منتظر تجميع باقي القطع
        chest.current_step_index = 3
        chest.save(update_fields=['current_step_index'])

        qc_pocket_s2 = QCRecord.objects.create(
            model=model,
            stage='before_print',
            part_type='shirt',
            routing_piece=pocket,
            routing_step_index=2,
            cycle_number=1,
            color_name='أبيض',
            size='M',
            pieces_cut=100,
            counted_pieces=98,
            defect_pieces=2,
            checked_by='فراز 1',
        )
        print_pocket_s3 = PrintDispatch.objects.create(
            model=model,
            print_house='مطبعة الجيب',
            piece_type='shirt',
            piece_label='الجيب',
            routing_piece=pocket,
            routing_step_index=3,
            cycle_number=1,
            pieces_count=98,
            received_pieces=98,
            status='تم الاستلام بالمصنع',
        )
        qc_sleeve_s2 = QCRecord.objects.create(
            model=model,
            stage='before_print',
            part_type='shirt',
            routing_piece=sleeve,
            routing_step_index=2,
            cycle_number=1,
            color_name='أبيض',
            size='M',
            pieces_cut=100,
            counted_pieces=99,
            defect_pieces=1,
            checked_by='فراز 1',
        )
        print_sleeve_s3 = PrintDispatch.objects.create(
            model=model,
            print_house='مطبعة الكم',
            piece_type='shirt',
            piece_label='الكم',
            routing_piece=sleeve,
            routing_step_index=3,
            cycle_number=1,
            pieces_count=99,
            received_pieces=0,
            status='مرسل للمطبعة',
        )
        qc_chest_s2 = QCRecord.objects.create(
            model=model,
            stage='before_print',
            part_type='shirt',
            routing_piece=chest,
            routing_step_index=2,
            cycle_number=1,
            color_name='أبيض',
            size='M',
            pieces_cut=100,
            counted_pieces=100,
            defect_pieces=0,
            checked_by='فراز 1',
        )

        # 1) التحقق من بيانات المعاينة للقطع المتاحة والتتبع الحي
        prev_res = self.sudo_client.get(f'/api/models/{model.client_id}/rollback-preview/')
        self.assertEqual(prev_res.status_code, status.HTTP_200_OK)
        self.assertTrue(prev_res.data['supports_piece_rollback'])
        pieces_map = {p['piece_name']: p for p in prev_res.data['rollbackable_pieces']}
        self.assertEqual(set(pieces_map.keys()), {'الجيب', 'الكم', 'الصدر'})
        self.assertEqual(pieces_map['الجيب']['current_step_index'], 4)
        self.assertTrue(pieces_map['الجيب']['can_rollback'])

        # التحقق من بيانات التتبع الحي (waiting_for_siblings + active_workshop + completed_steps)
        detail_res = self.sudo_client.get(f'/api/models/{model.client_id}/')
        self.assertEqual(detail_res.status_code, status.HTTP_200_OK)
        tracker = detail_res.data['routing_live_tracker']
        self.assertEqual(len(tracker['groups']), 1)
        t_grp = tracker['groups'][0]
        self.assertTrue(t_grp['is_waiting_for_convergence'])
        self.assertEqual(t_grp['ready_for_sewing_count'], 1)
        self.assertEqual(set(t_grp['pending_for_sewing_names']), {'الجيب', 'الكم'})
        t_pieces = {p['piece_name']: p for p in t_grp['pieces']}
        self.assertEqual(t_pieces['الكم']['active_workshop'], 'مطبعة الكم')
        self.assertEqual(t_pieces['الجيب']['completed_steps'], 3)
        self.assertTrue(t_pieces['الصدر']['waiting_for_siblings'])
        self.assertEqual(set(t_pieces['الصدر']['waiting_sibling_names']), {'الجيب', 'الكم'})

        # 2) تراجع «الجيب» فقط من خطوة 4 (عد بعد الطباعة) إلى خطوة 2 (عد قبل الطباعة) عبر Sudo
        rb_res = self.sudo_client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'scope': 'piece',
                'routing_piece_id': pocket.pk,
                'target_step_index': 2,
                'reason': 'إدخال الجيب في الطباعة بالخطأ قبل تعديل العد',
            },
            format='json',
        )
        self.assertEqual(rb_res.status_code, status.HTTP_200_OK, rb_res.data)

        # الجيب رجع لخطوة 2، بينما الكم (3) والصدر (3) لم يتأثرا إطلاقاً
        pocket.refresh_from_db()
        sleeve.refresh_from_db()
        chest.refresh_from_db()
        self.assertEqual(pocket.current_step_index, 2)
        self.assertEqual(sleeve.current_step_index, 3)
        self.assertEqual(chest.current_step_index, 3)

        # سجلات الجيب من خطوة >= 2 فقط حُذفت، وسجلات الكم والصدر والقص سليمة 100%
        self.assertFalse(QCRecord.objects.filter(pk=qc_pocket_s2.pk).exists())
        self.assertFalse(PrintDispatch.objects.filter(pk=print_pocket_s3.pk).exists())
        self.assertTrue(QCRecord.objects.filter(pk=qc_sleeve_s2.pk).exists())
        self.assertTrue(PrintDispatch.objects.filter(pk=print_sleeve_s3.pk).exists())
        self.assertTrue(QCRecord.objects.filter(pk=qc_chest_s2.pk).exists())
        self.assertEqual(CuttingRecord.objects.filter(model=model).count(), 1)

        # التحقق من تسجيل ModelStageRollbackLog و AuditLog (بما في ذلك Sudo)
        rb_log = ModelStageRollbackLog.objects.filter(model_item=model).first()
        self.assertIsNotNone(rb_log)
        self.assertEqual(rb_log.deleted_records_snapshot['scope'], 'piece')
        self.assertEqual(rb_log.deleted_records_snapshot['routing_piece_id'], pocket.pk)
        self.assertEqual(rb_log.deleted_records_snapshot['piece_name'], 'الجيب')
        self.assertEqual(rb_log.deleted_records_snapshot['group_name'], 'جروب التيشيرت')
        self.assertEqual(rb_log.deleted_records_snapshot['from_step_index'], 4)
        self.assertEqual(rb_log.deleted_records_snapshot['to_step_index'], 2)

        # التحقق من حقول الـ Serializer المستخرجة من Snapshot
        log_data = rb_res.data['rollback_log']
        self.assertEqual(log_data['scope'], 'piece')
        self.assertEqual(log_data['piece_name'], 'الجيب')
        self.assertEqual(log_data['group_name'], 'جروب التيشيرت')
        self.assertEqual(log_data['from_step_index'], 4)
        self.assertEqual(log_data['to_step_index'], 2)

        audit = AuditLog.objects.filter(
            action_type='model_stage_rollback',
            target_name=model.model_code,
        ).first()
        self.assertIsNotNone(audit)
        self.assertIn('الجيب', audit.details)

    def test_custom_piece_rollback_respects_merged_sewing_lock(self):
        model, grp, pocket, sleeve, chest = self._create_custom_tshirt_3_pieces_model(code='RT-PIECE-LOCK')
        pocket.current_step_index = 5  # sewing
        pocket.save(update_fields=['current_step_index'])
        sleeve.current_step_index = 5  # sewing
        sleeve.save(update_fields=['current_step_index'])
        chest.current_step_index = 3   # sewing
        chest.save(update_fields=['current_step_index'])

        # المجموعة أُرسلت بالفعل لورشة المكن
        SewingDispatch.objects.create(
            model=model,
            routing_group=grp,
            piece_type='shirt',
            piece_label='جروب التيشيرت',
            workshop_name='ورشة المكن الرئيسية',
            pieces_count=95,
            received_pieces=95,
            expected_delivery_date=self.future_date,
            status='تم الاستلام',
        )

        # محاولة تراجع «الجيب» وحده لما قبل المكن يجب أن تُرفض برسالة واضحة
        rb_res = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'scope': 'piece',
                'routing_piece_id': pocket.pk,
                'target_step_index': 3,
                'reason': 'محاولة تراجع قطعة بعد دمجها في المكن',
            },
            format='json',
        )
        self.assertEqual(rb_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('المكن', str(rb_res.data.get('detail', '')))

        pocket.refresh_from_db()
        self.assertEqual(pocket.current_step_index, 5)

    def test_legacy_single_part_rollback_without_touching_other_part(self):
        model = ModelItem.objects.create(
            model_code='LEG-PART-RB-01',
            model_type='ولادي',
            status='في قسم المكن',
            target_cut_quantity=120,
            total_cut_pieces=120,
            garment_composition='shirt_pants',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'sewing', 'pants': 'sewing'},
            sewing_shirt_workshop='ورشة تيشرت',
            sewing_shirt_status='in_workshop',
            sewing_shirt_pieces=100,
            sewing_pants_workshop='ورشة بنطلون',
            sewing_pants_status='in_workshop',
            sewing_pants_pieces=100,
        )
        CuttingRecord.objects.create(
            model=model, spread_number=1, part_type='shirt', cutter_name='ع', pieces_count=100
        )
        CuttingRecord.objects.create(
            model=model, spread_number=2, part_type='pants', cutter_name='ع', pieces_count=100
        )
        qc_shirt_after = QCRecord.objects.create(
            model=model, stage='after_print', part_type='shirt', color_name='أحمر', size='L',
            pieces_cut=100, counted_pieces=96, defect_pieces=4, checked_by='فراز',
        )
        qc_pants_after = QCRecord.objects.create(
            model=model, stage='after_print', part_type='pants', color_name='أحمر', size='L',
            pieces_cut=100, counted_pieces=98, defect_pieces=2, checked_by='فراز',
        )
        print_shirt = PrintDispatch.objects.create(
            model=model, print_house='مطبعة أ', piece_type='shirt', pieces_count=100,
            received_pieces=96, status='تم الاستلام بالمصنع',
        )
        print_pants = PrintDispatch.objects.create(
            model=model, print_house='مطبعة ب', piece_type='pants', pieces_count=100,
            received_pieces=98, status='تم الاستلام بالمصنع',
        )
        sew_shirt = SewingDispatch.objects.create(
            model=model, piece_type='shirt', workshop_name='ورشة تيشرت', pieces_count=96,
            expected_delivery_date=self.future_date, status='في ورشة المكن',
        )
        sew_pants = SewingDispatch.objects.create(
            model=model, piece_type='pants', workshop_name='ورشة بنطلون', pieces_count=98,
            expected_delivery_date=self.future_date, status='في ورشة المكن',
        )

        # تراجع التيشيرت (tshirt alias -> shirt) فقط إلى مرحلة printing دون المساس بالبنطلون
        rb_res = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'scope': 'piece',
                'part_type': 'tshirt',
                'target_stage': 'printing',
                'reason': 'إعادة طباعة التيشيرت فقط بينما البنطلون سليم في المكن',
            },
            format='json',
        )
        self.assertEqual(rb_res.status_code, status.HTTP_200_OK, rb_res.data)

        model.refresh_from_db()
        self.assertEqual(model.part_stages.get('shirt'), 'printing')
        self.assertEqual(model.part_stages.get('pants'), 'sewing')
        self.assertEqual(model.sewing_shirt_status, 'ready')
        self.assertEqual(model.sewing_pants_status, 'in_workshop')

        # سجلات التيشيرت حُذفت، وسجلات البنطلون سليمة 100%
        self.assertFalse(QCRecord.objects.filter(pk=qc_shirt_after.pk).exists())
        self.assertFalse(PrintDispatch.objects.filter(pk=print_shirt.pk).exists())
        self.assertFalse(SewingDispatch.objects.filter(pk=sew_shirt.pk).exists())
        self.assertTrue(QCRecord.objects.filter(pk=qc_pants_after.pk).exists())
        self.assertTrue(PrintDispatch.objects.filter(pk=print_pants.pk).exists())
        self.assertTrue(SewingDispatch.objects.filter(pk=sew_pants.pk).exists())

        # تسجيل ModelStageRollbackLog و AuditLog
        rb_log = ModelStageRollbackLog.objects.filter(model_item=model).first()
        self.assertIsNotNone(rb_log)
        self.assertEqual(rb_log.deleted_records_snapshot['scope'], 'piece')
        self.assertEqual(rb_log.deleted_records_snapshot['part_type'], 'shirt')
        self.assertEqual(rb_log.deleted_records_snapshot['piece_name'], 'تيشرت')

        audit = AuditLog.objects.filter(
            action_type='model_stage_rollback',
            target_name=model.model_code,
        ).first()
        self.assertIsNotNone(audit)
        self.assertIn('تيشرت', audit.details)

    def test_legacy_part_rollback_blocked_when_in_packaging_or_dest(self):
        model = ModelItem.objects.create(
            model_code='LEG-PACK-LOCK',
            model_type='ولادي',
            status='في التعبئة والتغليف',
            target_cut_quantity=80,
            total_cut_pieces=80,
            garment_composition='shirt_pants',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'packaging', 'pants': 'packaging'},
        )
        AssemblyStageRecord.objects.create(
            model=model,
            stage='packaging',
            vendor_name='ورشة تعبئة',
        )

        rb_res = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'scope': 'piece',
                'part_type': 'shirt',
                'target_stage': 'sewing',
                'reason': 'محاولة تراجع قطعة بعد التعبئة',
            },
            format='json',
        )
        self.assertEqual(rb_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('التعبئة', str(rb_res.data.get('detail', '')))

    def test_full_model_rollback_remains_backwards_compatible(self):
        model = ModelItem.objects.create(
            model_code='FULL-COMPAT-01',
            model_type='حريمي',
            status='في قسم المكن',
            target_cut_quantity=60,
            total_cut_pieces=60,
            garment_composition='shirt_pants',
            garment_parts=['shirt', 'pants'],
            part_stages={'shirt': 'sewing', 'pants': 'sewing'},
        )
        SewingDispatch.objects.create(
            model=model, piece_type='shirt', workshop_name='ورشة 1', pieces_count=60,
            expected_delivery_date=self.future_date, status='في ورشة المكن',
        )
        SewingDispatch.objects.create(
            model=model, piece_type='pants', workshop_name='ورشة 2', pieces_count=60,
            expected_delivery_date=self.future_date, status='في ورشة المكن',
        )

        # بدون إرسال scope (الافتراضي 'model') — توافق كامل 100%
        rb_res = self.client.post(
            f'/api/models/{model.client_id}/rollback-stage/',
            {
                'target_stage': 'qc_before_print',
                'reason': 'تراجع كامل للموديل',
            },
            format='json',
        )
        self.assertEqual(rb_res.status_code, status.HTTP_200_OK, rb_res.data)
        model.refresh_from_db()
        self.assertEqual(model.part_stages, {'shirt': 'qc_before_print', 'pants': 'qc_before_print'})
        self.assertEqual(SewingDispatch.objects.filter(model=model).count(), 0)
        self.assertEqual(rb_res.data['rollback_log']['scope'], 'model')
