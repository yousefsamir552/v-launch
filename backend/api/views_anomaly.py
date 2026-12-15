"""
API endpoints for Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات).

Routes:
- GET  /api/material-anomalies/              (requires material_anomaly_alerts / resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/ignore/  (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/revert/  (requires material_anomaly_resolve / manage_permissions / Sudo)
- POST /api/material-anomalies/<id>/correct/ (requires material_anomaly_resolve / manage_permissions / Sudo)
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
    remediate_anomaly_correct,
    remediate_anomaly_ignore,
    remediate_anomaly_revert,
    serialize_material_anomaly,
)
from .services_fabric_ledger import (
    reconcile_historical_fabric_discrepancy,
    scan_historical_fabric_discrepancies,
)
from .services_schema_seed import ensure_initial_seed


class MaterialAnomalyViewSet(viewsets.ViewSet):
    """Queue and remediation API for material anomalies & tampering events."""

    permission_classes = [CanViewMaterialAnomalies]

    def get_permissions(self):
        if getattr(self, 'action', None) in ('ignore', 'revert', 'correct', 'fabric_audit_reconcile'):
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
        # 'all' or empty returns all statuses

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

        items = [serialize_material_anomaly(ev) for ev in qs[:250]]
        return Response({
            'results': items,
            'open_count': open_count,
            'critical_count': critical_count,
            'resolved_count': resolved_count,
            'can_resolve': can_resolve_material_anomalies(profile),
        })

    def retrieve(self, request, pk=None):
        ensure_initial_seed()
        ev = MaterialAnomalyEvent.objects.filter(pk=pk).first()
        if ev is None:
            return Response({'detail': 'حدث الرقابة غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(serialize_material_anomaly(ev))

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
        return Response(serialize_material_anomaly(event))

    @action(detail=False, methods=['get'], url_path='fabric-audit')
    def fabric_audit(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        report = scan_historical_fabric_discrepancies()
        return Response({
            **report,
            'can_resolve': can_resolve_material_anomalies(profile),
        })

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
        return Response(serialize_material_anomaly(event))

    @action(detail=False, methods=['get'], url_path='fabric-audit')
    def fabric_audit(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        report = scan_historical_fabric_discrepancies()
        return Response({
            **report,
            'can_resolve': can_resolve_material_anomalies(profile),
        })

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
        return Response(serialize_material_anomaly(event))

    @action(detail=False, methods=['get'], url_path='fabric-audit')
    def fabric_audit(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None)
        report = scan_historical_fabric_discrepancies()
        return Response({
            **report,
            'can_resolve': can_resolve_material_anomalies(profile),
        })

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
