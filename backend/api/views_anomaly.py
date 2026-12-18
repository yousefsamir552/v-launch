"""
API endpoints for Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات).

Routes:
- GET  /api/material-anomalies/                      (requires material_anomaly_alerts / resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/ignore/          (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/revert/          (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/correct/         (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/bulk-approve/         (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/promote-consumable/ (requires material_anomaly_resolve / manage_permissions / Sudo)
"""
from django.db.models import Q
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from .models_warehouse import MaterialAnomalyEvent
from .permissions import (
    CanResolveMaterialAnomalies,
    CanViewMaterialAnomalies,
    can_resolve_material_anomalies,
)
from .services_anomaly import (
    enrich_and_serialize_material_anomalies,
    promote_accessory_to_consumable_and_approve,
    remediate_anomalies_bulk_approve,
    remediate_anomaly_correct,
    remediate_anomaly_ignore,
    remediate_anomaly_revert,
    serialize_material_anomaly,
)
from .services_fabric_ledger import (
    reconcile_historical_fabric_discrepancies_batch,
    reconcile_historical_fabric_discrepancy,
    scan_historical_fabric_discrepancies,
)
from .services_schema_seed import ensure_initial_seed


class MaterialAnomalyViewSet(viewsets.ViewSet):
    """Queue and remediation API for material anomalies & tampering events."""

    permission_classes = [CanViewMaterialAnomalies]

    def get_permissions(self):
        if getattr(self, 'action', None) in (
            'ignore',
            'revert',
            'correct',
            'bulk_approve',
            'promote_consumable',
            'fabric_audit_reconcile',
            'fabric_audit_reconcile_batch',
        ):
            return [CanResolveMaterialAnomalies()]
        return [CanViewMaterialAnomalies()]

    def list(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)

        qs = MaterialAnomalyEvent.objects.all()
        status_param = str(request.query_params.get('status') or '').strip().lower()
        if status_param == 'open':
            qs = qs.filter(status='open')
        elif status_param == 'resolved':
            qs = qs.filter(status__in=('ignored', 'reverted', 'corrected'))
        elif status_param in ('ignored', 'reverted', 'corrected'):
            qs = qs.filter(status=status_param)

        anomaly_type = str(request.query_params.get('anomaly_type') or '').strip()
        if anomaly_type and anomaly_type != 'all':
            qs = qs.filter(anomaly_type=anomaly_type)

        search = str(request.query_params.get('search') or request.query_params.get('q') or '').strip()
        if search:
            qs = qs.filter(
                Q(model_code_snapshot__icontains=search)
                | Q(model_name_snapshot__icontains=search)
                | Q(material_name_snapshot__icontains=search)
                | Q(actor_name__icontains=search)
                | Q(resolution_note__icontains=search)
                | Q(resolved_by_name__icontains=search)
            )

        open_qs = MaterialAnomalyEvent.objects.filter(status='open')
        open_count = open_qs.count()
        critical_count = open_qs.filter(severity='critical').count()
        resolved_count = MaterialAnomalyEvent.objects.filter(
            status__in=('ignored', 'reverted', 'corrected')
        ).count()

        items = enrich_and_serialize_material_anomalies(list(qs[:250]), viewer_profile=profile)
        return Response({
            'results': items,
            'open_count': open_count,
            'critical_count': critical_count,
            'resolved_count': resolved_count,
            'can_resolve': can_resolve_material_anomalies(profile),
        })

    def retrieve(self, request, pk=None):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        ev = MaterialAnomalyEvent.objects.filter(pk=pk).first()
        if ev is None:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(serialize_material_anomaly(ev, viewer_profile=profile))

    @action(detail=True, methods=['post'])
    def ignore(self, request, pk=None):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        note = str(data.get('resolution_note') or data.get('note') or '').strip()
        try:
            event = remediate_anomaly_ignore(
                int(pk),
                profile=profile,
                resolution_note=note,
                request=request,
            )
        except MaterialAnomalyEvent.DoesNotExist:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(serialize_material_anomaly(event, viewer_profile=profile))

    @action(detail=False, methods=['post'], url_path='bulk-approve')
    def bulk_approve(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        anomaly_ids = data.get('anomaly_ids')
        if anomaly_ids is not None and not isinstance(anomaly_ids, list):
            return Response(
                {'detail': 'حقل anomaly_ids يجب أن يكون قائمة من الأرقام.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        anomaly_type = str(data.get('anomaly_type') or '').strip()
        search = str(data.get('search') or data.get('q') or '').strip()
        raw_inc_crit = data.get('include_critical', True)
        include_critical = (
            raw_inc_crit
            if isinstance(raw_inc_crit, bool)
            else str(raw_inc_crit).strip().lower() not in ('false', '0', 'no')
        )
        note = str(data.get('resolution_note') or data.get('note') or '').strip()
        result = remediate_anomalies_bulk_approve(
            profile=profile,
            anomaly_ids=anomaly_ids,
            anomaly_type=anomaly_type,
            search=search,
            include_critical=include_critical,
            resolution_note=note,
            request=request,
        )
        open_qs = MaterialAnomalyEvent.objects.filter(status='open')
        return Response({
            **result,
            'open_count': open_qs.count(),
            'critical_count': open_qs.filter(severity='critical').count(),
            'resolved_count': MaterialAnomalyEvent.objects.filter(
                status__in=('ignored', 'reverted', 'corrected')
            ).count(),
        })

    @action(detail=True, methods=['post'], url_path='promote-consumable')
    def promote_consumable(self, request, pk=None):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        note = str(data.get('resolution_note') or data.get('note') or '').strip()
        try:
            result = promote_accessory_to_consumable_and_approve(
                int(pk),
                profile=profile,
                resolution_note=note,
                request=request,
            )
        except MaterialAnomalyEvent.DoesNotExist:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        open_qs = MaterialAnomalyEvent.objects.filter(status='open')
        return Response({
            **result,
            'open_count': open_qs.count(),
            'critical_count': open_qs.filter(severity='critical').count(),
            'resolved_count': MaterialAnomalyEvent.objects.filter(
                status__in=('ignored', 'reverted', 'corrected')
            ).count(),
        })

    @action(detail=True, methods=['post'])
    def revert(self, request, pk=None):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        note = str(data.get('resolution_note') or data.get('note') or '').strip()
        try:
            event = remediate_anomaly_revert(
                int(pk),
                profile=profile,
                resolution_note=note,
                request=request,
            )
        except MaterialAnomalyEvent.DoesNotExist:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(serialize_material_anomaly(event, viewer_profile=profile))

    @action(detail=True, methods=['post'])
    def correct(self, request, pk=None):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        corrected_val = data.get('corrected_value')
        note = str(data.get('resolution_note') or data.get('note') or '').strip()
        try:
            event = remediate_anomaly_correct(
                int(pk),
                corrected_value=corrected_val,
                profile=profile,
                resolution_note=note,
                request=request,
            )
        except MaterialAnomalyEvent.DoesNotExist:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(serialize_material_anomaly(event, viewer_profile=profile))

    @action(detail=False, methods=['get'], url_path='fabric-audit')
    def fabric_audit(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        report = scan_historical_fabric_discrepancies()
        response = Response({
            **report,
            'can_resolve': can_resolve_material_anomalies(profile),
        })
        response['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        response['Pragma'] = 'no-cache'
        return response

    @action(detail=False, methods=['post'], url_path='fabric-audit/reconcile')
    def fabric_audit_reconcile(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        model_ref = data.get('model_id') if 'model_id' in data else data.get('modelId')
        color_ref = (
            data.get('fabric_color_id')
            if 'fabric_color_id' in data
            else (data.get('fabricColorId') if 'fabricColorId' in data else data.get('color_id'))
        )
        mode = data.get('mode')
        note = str(data.get('note') or data.get('resolution_note') or '').strip()
        if not model_ref or not color_ref:
            return Response(
                {'detail': 'يجب تحديد الموديل ولون القماش المطلوب تسويتهما.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            result = reconcile_historical_fabric_discrepancy(
                model_ref=model_ref,
                fabric_color_ref=color_ref,
                mode=mode,
                note=note,
                profile=profile,
                request=request,
            )
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='fabric-audit/reconcile-batch')
    def fabric_audit_reconcile_batch(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        data = request.data if isinstance(request.data, dict) else {}
        mode = str(data.get('mode') or '').strip().lower()
        if mode not in ('sync_to_planned', 'sync_to_actual_cut'):
            msg = 'وضع التسوية غير صالح؛ يجب اختيار sync_to_planned أو sync_to_actual_cut.'
            return Response({'detail': msg, 'error': msg}, status=status.HTTP_400_BAD_REQUEST)

        items = data.get('items')
        if not isinstance(items, list) or len(items) == 0:
            msg = 'يجب تحديد بند واحد على الأقل للتسوية الجماعية.'
            return Response({'detail': msg, 'error': msg}, status=status.HTTP_400_BAD_REQUEST)
        if len(items) > 500:
            msg = 'الحد الأقصى للدفعة الواحدة هو 500 بند؛ يرجى تقسيم التسوية على دفعات أصغر.'
            return Response({'detail': msg, 'error': msg}, status=status.HTTP_400_BAD_REQUEST)

        note = str(data.get('note') or data.get('resolution_note') or '').strip()
        try:
            result = reconcile_historical_fabric_discrepancies_batch(
                items=items,
                mode=mode,
                actor=profile,
                note=note,
                request=request,
            )
        except (ValueError, TypeError) as exc:
            return Response({'detail': str(exc), 'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)
