from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    AuthViewSet, StateViewSet, ImageUploadViewSet, GlobalSettingsViewSet,
    RoleViewSet, UserProfileViewSet, SizeDefViewSet, SupplierViewSet,
    WorkshopViewSet,
    FabricViewSet, FabricColorViewSet, FabricTransactionViewSet,
    AccessoryTypeViewSet, AccessoryViewSet, AccessoryTransactionViewSet,
    PurchaseRequestViewSet,
    FactoryBrandViewSet,
    ModelItemViewSet, ModelRequirementViewSet, ModelAccessoryViewSet,
    ModelSecondaryRequirementViewSet,
    ModelStageRollbackLogViewSet,
    CuttingRecordViewSet, QCRecordViewSet, PrintDispatchViewSet,
    SewingDispatchViewSet, DozenProductionViewSet, FinishedGoodsStockViewSet,
    CustomerViewSet, InvoiceViewSet,
    CustomerPaymentViewSet, SalesReturnInvoiceViewSet,
    NotificationViewSet, InternalMessageViewSet,
    AuditLogViewSet, ReportsViewSet, ExecutiveDashboardViewSet,
    HRJobTitleViewSet, HREmployeeViewSet, HRAttendanceSettingsViewSet,
    HRAttendanceRecordViewSet, HRPenaltyViewSet, HRLoanViewSet,
    HRBonusPlanViewSet, HRDirectBonusViewSet,
    HRPayrollSnapshotViewSet,
    PackagingMaterialRuleViewSet, PackagingMaterialTransactionViewSet,
    WorkshopEvaluationViewSet,
    FactoryResetViewSet,
    pwa_manifest_view,
)
from .hr_reports import HRReportsViewSet

router = DefaultRouter()
router.register(r'auth', AuthViewSet, basename='auth')
router.register(r'state', StateViewSet, basename='state')
router.register(r'upload-image', ImageUploadViewSet, basename='upload-image')
router.register(r'global-settings', GlobalSettingsViewSet, basename='global-settings')
router.register(r'roles', RoleViewSet)
router.register(r'users', UserProfileViewSet)
router.register(r'sizes', SizeDefViewSet)
router.register(r'suppliers', SupplierViewSet)
router.register(r'workshops', WorkshopViewSet)
router.register(r'factories', FactoryBrandViewSet, basename='factories')
router.register(r'fabrics', FabricViewSet)
router.register(r'fabric-colors', FabricColorViewSet)
router.register(r'fabric-transactions', FabricTransactionViewSet)
router.register(r'accessory-types', AccessoryTypeViewSet)
router.register(r'accessories', AccessoryViewSet)
router.register(r'accessory-transactions', AccessoryTransactionViewSet)
router.register(r'purchase-requests', PurchaseRequestViewSet)
router.register(r'models', ModelItemViewSet)
router.register(r'model-stage-rollbacks', ModelStageRollbackLogViewSet, basename='model-stage-rollbacks')
router.register(r'model-requirements', ModelRequirementViewSet)
router.register(r'model-accessories', ModelAccessoryViewSet)
router.register(r'model-secondary-requirements', ModelSecondaryRequirementViewSet, basename='model-secondary-requirements')
router.register(r'cutting-records', CuttingRecordViewSet)
router.register(r'qc-records', QCRecordViewSet)
router.register(r'dispatches', PrintDispatchViewSet)
router.register(r'sewing-dispatches', SewingDispatchViewSet)
router.register(r'dozens', DozenProductionViewSet, basename='dozens')
router.register(r'finished-goods', FinishedGoodsStockViewSet, basename='finished-goods')
router.register(r'accounting/customers', CustomerViewSet, basename='accounting-customers')
router.register(r'accounting/payments', CustomerPaymentViewSet, basename='accounting-payments')
router.register(r'accounting/invoices', InvoiceViewSet, basename='accounting-invoices')
router.register(r'accounting/returns', SalesReturnInvoiceViewSet, basename='accounting-returns')
router.register(r'notifications', NotificationViewSet, basename='notifications')
router.register(r'internal-messages', InternalMessageViewSet, basename='internal-messages')
router.register(r'audit-logs', AuditLogViewSet)
router.register(r'reports', ReportsViewSet, basename='reports')
router.register(r'executive-dashboard', ExecutiveDashboardViewSet, basename='executive-dashboard')
router.register(r'hr-job-titles', HRJobTitleViewSet, basename='hr-job-titles')
router.register(r'hr-employees', HREmployeeViewSet, basename='hr-employees')
router.register(r'hr-attendance-settings', HRAttendanceSettingsViewSet, basename='hr-attendance-settings')
router.register(r'hr-attendance-records', HRAttendanceRecordViewSet, basename='hr-attendance-records')
router.register(r'hr-penalties', HRPenaltyViewSet, basename='hr-penalties')
router.register(r'hr-loans', HRLoanViewSet, basename='hr-loans')
router.register(r'hr-bonus-plans', HRBonusPlanViewSet, basename='hr-bonus-plans')
router.register(r'hr-direct-bonuses', HRDirectBonusViewSet, basename='hr-direct-bonuses')
router.register(r'hr-payroll-snapshots', HRPayrollSnapshotViewSet, basename='hr-payroll-snapshots')
router.register(r'hr-reports', HRReportsViewSet, basename='hr-reports')
router.register(r'packaging-material-rules', PackagingMaterialRuleViewSet, basename='packaging-material-rules')
router.register(r'packaging-material-transactions', PackagingMaterialTransactionViewSet, basename='packaging-material-transactions')
router.register(r'workshop-evaluations', WorkshopEvaluationViewSet, basename='workshop-evaluations')
# تصفير بيانات المصنع الانتقائي (sudo فقط)
router.register(r'factory-reset', FactoryResetViewSet, basename='factory-reset')

urlpatterns = [
    path('manifest.webmanifest', pwa_manifest_view, name='pwa-manifest'),
    # نقاط نهاية مختصرة لقالب الحضور ومراجعة أكواد البصمة غير المعروفة (متطابقة مع HRAttendanceRecordViewSet)
    path(
        'hr-attendance/import-template/',
        HRAttendanceRecordViewSet.as_view({'get': 'import_template'}),
        name='hr-attendance-import-template',
    ),
    path(
        'hr-attendance/upload-sheet/',
        HRAttendanceRecordViewSet.as_view({'post': 'upload_sheet'}),
        name='hr-attendance-upload-sheet',
    ),
    path(
        'hr-attendance/unmatched/',
        HRAttendanceRecordViewSet.as_view({'get': 'unmatched'}),
        name='hr-attendance-unmatched',
    ),
    path(
        'hr-attendance/unmatched/resolve/',
        HRAttendanceRecordViewSet.as_view({'post': 'unmatched_resolve'}),
        name='hr-attendance-unmatched-resolve',
    ),
    path(
        'hr-attendance/unmatched/dismiss/',
        HRAttendanceRecordViewSet.as_view({'post': 'unmatched_dismiss'}),
        name='hr-attendance-unmatched-dismiss',
    ),
    path('', include(router.urls)),
]
