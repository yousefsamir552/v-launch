from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    AuthViewSet, StateViewSet, ImageUploadViewSet, MediaImageServeView, GlobalSettingsViewSet,
    PublicBrandingView, BrandingLogoView,
    RoleViewSet, UserProfileViewSet, SizeDefViewSet, SupplierViewSet,
    WorkshopViewSet,
    FabricViewSet, FabricColorViewSet, FabricTransactionViewSet,
    FabricCycleCountListCreateView,
    AccessoryTypeViewSet, AccessoryGroupViewSet, AccessoryViewSet, AccessoryTransactionViewSet,
    AccessoryCycleCountListCreateView,
    PurchaseRequestViewSet,
    FactoryBrandViewSet,
    ModelItemViewSet, ModelRequirementViewSet, ModelAccessoryViewSet,
    ModelSecondaryRequirementViewSet,
    ModelStageRollbackLogViewSet,
    CuttingRecordViewSet, QCRecordViewSet, PrintDispatchViewSet,
    SewingDispatchViewSet, FinishingRecordOpsViewSet, AssemblyRecordOpsViewSet, DozenProductionViewSet, FinishedGoodsStockViewSet,
    CustomerViewSet, InvoiceViewSet,
    CustomerPaymentViewSet, SalesReturnInvoiceViewSet,
    AccountingSeasonViewSet, CustomerChequeViewSet, CustomerAdjustmentViewSet,
    NotificationViewSet, InternalMessageViewSet,
    AuditLogViewSet, ReportsViewSet, ProductionSpeedAnalyticsView, ExecutiveDashboardViewSet,
    HRJobTitleViewSet, HREmployeeViewSet, HRAttendanceSettingsViewSet,
    HRAttendanceRecordViewSet, HRPenaltyViewSet, HRLoanViewSet,
    HRBonusPlanViewSet, HRDirectBonusViewSet,
    HRPayrollSnapshotViewSet,
    PackagingMaterialRuleViewSet, PackagingMaterialTransactionViewSet,
    WorkshopEvaluationViewSet,
    FactoryResetViewSet,
    GlobalSearchView,
    DatabaseBackupView,
    BackupStatusView,
    BackupSnapshotCreateView,
    BackupDownloadTicketView,
    BackupStreamDownloadView,
    CustomIconsListView,
    CustomIconsResetAllView,
    CustomIconDetailView,
    pwa_manifest_view,
    ChatContactsView,
    ChatConversationListCreateView,
    ChatConversationDetailView,
    ChatConversationMembersView,
    ChatConversationMemberDeleteView,
    ChatConversationRemoveMemberView,
    ChatConversationLeaveView,
    ChatConversationMessagesView,
    ChatConversationMediaView,
    ChatConversationToggleMuteView,
    ChatConversationBotAlertsView,
    ChatConversationMarkReadView,
    ChatMessageDetailView,
    ChatMessageForwardView,
    ChatMessageTogglePinView,
    ChatMessageReactView,
    ChatMessageAcknowledgeView,
    ChatMessageToggleSaveView,
    ChatSavedMessagesView,
    ChatDeletedAuditView,
    ChatUploadMediaView,
    ChatLocalMediaServeView,
    ChatRingCreateView,
    ChatRingDismissView,
    ChatTypingView,
    ChatPulseView,
    PersonalTaskViewSet,
    PersonalTaskCheckRemindersView,
    DelegatedTaskViewSet,
    TasksSummaryView,
    TasksCronDispatchRemindersView,
    TaskAssigneesView,
    TaskUploadMediaView,
    TaskLocalMediaServeView,
    PushConfigView,
    PushSubscribeView,
    PushUnsubscribeView,
    PushTestView,
    PushPreferencesView,
    PushUploadCustomSoundView,
    PushDeleteCustomSoundView,
    PushServeCustomSoundView,
    MaterialAnomalyViewSet,
    AIStatusView,
    AISettingsUpdateView,
    AITestConnectionView,
    AIScanModelFabricsView,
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
router.register(r'accessory-groups', AccessoryGroupViewSet, basename='accessory-groups')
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
router.register(r'finishing-records', FinishingRecordOpsViewSet, basename='finishing-records')
router.register(r'assembly-records', AssemblyRecordOpsViewSet, basename='assembly-records')
router.register(r'dozens', DozenProductionViewSet, basename='dozens')
router.register(r'finished-goods', FinishedGoodsStockViewSet, basename='finished-goods')
router.register(r'accounting/seasons', AccountingSeasonViewSet, basename='accounting-seasons')
router.register(r'accounting/cheques', CustomerChequeViewSet, basename='accounting-cheques')
router.register(r'accounting/adjustments', CustomerAdjustmentViewSet, basename='accounting-adjustments')
router.register(r'accounting/customers', CustomerViewSet, basename='accounting-customers')
router.register(r'accounting/payments', CustomerPaymentViewSet, basename='accounting-payments')
router.register(r'accounting/invoices', InvoiceViewSet, basename='accounting-invoices')
router.register(r'accounting/returns', SalesReturnInvoiceViewSet, basename='accounting-returns')
router.register(r'accounting/sales-returns', SalesReturnInvoiceViewSet, basename='accounting-sales-returns')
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
# قائمة المهام الموحدة (المهام الشخصية + المهام الموكلة)
router.register(r'tasks/personal', PersonalTaskViewSet, basename='tasks-personal')
router.register(r'tasks/delegated', DelegatedTaskViewSet, basename='tasks-delegated')
# رقابة الخامات والانحرافات (Material Anomaly & Tampering Monitor)
router.register(r'material-anomalies', MaterialAnomalyViewSet, basename='material-anomalies')

urlpatterns = [
    path('manifest.webmanifest', pwa_manifest_view, name='pwa-manifest'),
    path('branding/', PublicBrandingView.as_view(), name='public-branding'),
    path('branding/logo/', BrandingLogoView.as_view(), name='branding-logo'),
    path('media/image/', MediaImageServeView.as_view(), name='media-image'),
    path('global-search/', GlobalSearchView.as_view(), name='global-search'),
    # الجرد الفعلي الدوري وتسوية الميزان لمخزن القماش (Periodic Physical Fabric Cycle Count)
    path('fabric-cycle-counts/', FabricCycleCountListCreateView.as_view(), name='fabric-cycle-counts'),
    # الجرد الفعلي الدوري لمخزن الإكسسوارات (Periodic Physical Accessories Cycle Count)
    path('accessory-cycle-counts/', AccessoryCycleCountListCreateView.as_view(), name='accessory-cycle-counts'),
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
    # نظام الرسائل والشات الداخلي المتكامل للمصنع
    path('chat/contacts/', ChatContactsView.as_view(), name='chat-contacts'),
    path('chat/conversations/', ChatConversationListCreateView.as_view(), name='chat-conversations'),
    path('chat/conversations/<int:pk>/', ChatConversationDetailView.as_view(), name='chat-conversation-detail'),
    path('chat/conversations/<int:pk>/members/', ChatConversationMembersView.as_view(), name='chat-conversation-members'),
    path('chat/conversations/<int:pk>/members/<str:member_key>/', ChatConversationMemberDeleteView.as_view(), name='chat-conversation-member-delete'),
    path('chat/conversations/<int:pk>/remove-member/', ChatConversationRemoveMemberView.as_view(), name='chat-conversation-remove-member'),
    path('chat/conversations/<int:pk>/leave/', ChatConversationLeaveView.as_view(), name='chat-conversation-leave'),
    path('chat/conversations/<int:pk>/messages/', ChatConversationMessagesView.as_view(), name='chat-conversation-messages'),
    path('chat/conversations/<int:pk>/media/', ChatConversationMediaView.as_view(), name='chat-conversation-media'),
    path('chat/conversations/<int:pk>/toggle-mute/', ChatConversationToggleMuteView.as_view(), name='chat-conversation-toggle-mute'),
    path('chat/conversations/<int:pk>/bot-alerts/', ChatConversationBotAlertsView.as_view(), name='chat-conversation-bot-alerts'),
    path('chat/conversations/<int:pk>/mark-read/', ChatConversationMarkReadView.as_view(), name='chat-conversation-mark-read'),
    path('chat/conversations/<int:pk>/mark_read/', ChatConversationMarkReadView.as_view(), name='chat-conversation-mark-read-legacy'),
    path('chat/messages/<int:pk>/', ChatMessageDetailView.as_view(), name='chat-message-detail'),
    path('chat/messages/<int:pk>/forward/', ChatMessageForwardView.as_view(), name='chat-message-forward'),
    path('chat/messages/<int:pk>/toggle-pin/', ChatMessageTogglePinView.as_view(), name='chat-message-toggle-pin'),
    path('chat/messages/<int:pk>/react/', ChatMessageReactView.as_view(), name='chat-message-react'),
    path('chat/messages/<int:pk>/acknowledge/', ChatMessageAcknowledgeView.as_view(), name='chat-message-acknowledge'),
    path('chat/messages/<int:pk>/toggle-save/', ChatMessageToggleSaveView.as_view(), name='chat-message-toggle-save'),
    path('chat/saved/', ChatSavedMessagesView.as_view(), name='chat-saved-messages'),
    path('chat/deleted-audit/', ChatDeletedAuditView.as_view(), name='chat-deleted-audit'),
    path('chat/upload-media/', ChatUploadMediaView.as_view(), name='chat-upload-media'),
    path('chat/local-media/<path:key>', ChatLocalMediaServeView.as_view(), name='chat-local-media'),
    path('chat/ring/', ChatRingCreateView.as_view(), name='chat-ring-create'),
    path('chat/ring/<int:pk>/dismiss/', ChatRingDismissView.as_view(), name='chat-ring-dismiss'),
    path('chat/typing/', ChatTypingView.as_view(), name='chat-typing'),
    path('chat/pulse/', ChatPulseView.as_view(), name='chat-pulse'),
    # قائمة المهام الموحدة — الملخص وقائمة الموظفين ووسائط المهام وتذكيرات المهام والـ Cron
    path('tasks/summary/', TasksSummaryView.as_view(), name='tasks-summary'),
    path('tasks/personal/check-reminders/', PersonalTaskCheckRemindersView.as_view(), name='tasks-personal-check-reminders'),
    path('tasks/cron/dispatch-reminders/', TasksCronDispatchRemindersView.as_view(), name='tasks-cron-dispatch-reminders'),
    path('tasks/assignees/', TaskAssigneesView.as_view(), name='tasks-assignees'),
    path('tasks/upload-media/', TaskUploadMediaView.as_view(), name='tasks-upload-media'),
    path('tasks/local-media/<path:key>', TaskLocalMediaServeView.as_view(), name='tasks-local-media'),
    # إشعارات الدفع (Web Push VAPID) وتفضيلات الأصوات والإشعارات
    path('push/config/', PushConfigView.as_view(), name='push-config'),
    path('push/subscribe/', PushSubscribeView.as_view(), name='push-subscribe'),
    path('push/unsubscribe/', PushUnsubscribeView.as_view(), name='push-unsubscribe'),
    path('push/test/', PushTestView.as_view(), name='push-test'),
    path('push/preferences/', PushPreferencesView.as_view(), name='push-preferences'),
    path('push/preferences/upload-sound/', PushUploadCustomSoundView.as_view(), name='push-upload-sound'),
    path('push/preferences/delete-sound/<str:slot>/', PushDeleteCustomSoundView.as_view(), name='push-delete-sound'),
    path('push/preferences/sound/<str:slot>/', PushServeCustomSoundView.as_view(), name='push-serve-sound'),
    # الذكاء الاصطناعي المركزي (Google Gemini AI)
    path('ai/status/', AIStatusView.as_view(), name='ai-status'),
    path('ai/settings/', AISettingsUpdateView.as_view(), name='ai-settings'),
    path('ai/test-connection/', AITestConnectionView.as_view(), name='ai-test-connection'),
    path('ai/scan-model-fabrics/', AIScanModelFabricsView.as_view(), name='ai-scan-model-fabrics'),
    # النسخ الاحتياطي الكامل لقاعدة البيانات ومركز الاسترجاع (sudo فقط) وتخصيص أيقونات الموقع (SVG)
    path('settings/database-backup/', DatabaseBackupView.as_view(), name='settings-database-backup'),
    path('settings/backups/status/', BackupStatusView.as_view(), name='settings-backups-status'),
    path('settings/backups/snapshot/', BackupSnapshotCreateView.as_view(), name='settings-backups-snapshot'),
    path('settings/backups/download-ticket/', BackupDownloadTicketView.as_view(), name='settings-backups-download-ticket'),
    path('settings/backups/stream/', BackupStreamDownloadView.as_view(), name='settings-backups-stream'),
    path('settings/custom-icons/', CustomIconsListView.as_view(), name='settings-custom-icons-list'),
    path('settings/custom-icons/reset-all/', CustomIconsResetAllView.as_view(), name='settings-custom-icons-reset-all'),
    path('settings/custom-icons/<str:icon_key>/', CustomIconDetailView.as_view(), name='settings-custom-icons-detail'),
    # تحليلات الإنتاج والسرعة ومقارنة العمال والأقسام (Read-Only, Zero-N+1)
    path('reports/production-speed/', ProductionSpeedAnalyticsView.as_view(), name='reports-production-speed'),
    # فروق وبواقي التعبئة والتغليف (المتوقع مقابل الفعلي لكل لون × مقاس)
    path(
        'assembly-stages/<str:pk>/packaging-variance/',
        AssemblyRecordOpsViewSet.as_view({
            'get': 'packaging_variance',
            'put': 'packaging_variance',
            'patch': 'packaging_variance',
        }),
        name='assembly-stage-packaging-variance',
    ),
    path(
        'accounting/cheques/bad-drawers/<str:drawer_id>/',
        CustomerChequeViewSet.as_view({'delete': 'delete_bad_drawer'}),
        name='accounting-cheques-bad-drawer-detail',
    ),
    path('', include(router.urls)),
]
