from django.contrib import admin
from .models import (
    SystemSetting, GlobalSettings, AIUsageLog, Role, UserProfile, SizeDef, Supplier, Workshop,
    Fabric, FabricColor, FabricTransaction,
    AccessoryType, Accessory, AccessoryTransaction, PurchaseRequest,
    ModelItem, ModelRequirement, ModelAccessory, ModelTimeline, ModelChatterNote,
    ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep,
    CuttingRecord, CuttingSpreadLayer, QCRecord, PrintDispatch,
    SewingDispatch, AppNotification, InternalMessage, AuditLog,
    WorkshopEvaluation,
    PackagingMaterialRule, PackagingMaterialSizeRule, PackagingMaterialTransaction,
    HRJobTitle, HREmployee, HRAttendanceSettings,
    HRAttendanceRecord, HRUnmatchedAttendancePunch, HRPenalty, HRLoan, HRPayrollSnapshot,
    Customer, Invoice, InvoiceItem,
    CustomerPayment, PaymentCollectionBatch, SalesReturnInvoice, SalesReturnItem,
    AccountingSeason, CustomerSeasonOpeningBalance,
    CustomerCheque, BadChequeDrawer, CustomerAdjustment,
    DashboardAlertState,
    ChatConversation, ChatMembership, ChatMessage, ChatRing, UserPresence,
)


@admin.register(SystemSetting)
class SystemSettingAdmin(admin.ModelAdmin):
    list_display = ('key', 'updated_at')


@admin.register(GlobalSettings)
class GlobalSettingsAdmin(admin.ModelAdmin):
    list_display = ('site_name', 'ai_enabled', 'ai_model', 'updated_by', 'updated_at')


@admin.register(AIUsageLog)
class AIUsageLogAdmin(admin.ModelAdmin):
    list_display = ('id', 'feature', 'model_name', 'user', 'success', 'latency_ms', 'input_tokens', 'output_tokens', 'error_code', 'created_at')
    list_filter = ('success', 'feature', 'model_name')
    search_fields = ('feature', 'model_name', 'error_code')


@admin.register(Role)
class RoleAdmin(admin.ModelAdmin):
    list_display = ('name', 'client_id', 'description', 'rank_level', 'created_at')


@admin.register(UserProfile)
class UserProfileAdmin(admin.ModelAdmin):
    list_display = ('username', 'real_name', 'role', 'is_sudo', 'is_active', 'created_by', 'last_active')
    list_filter = ('is_sudo', 'is_active', 'role')
    search_fields = ('username', 'real_name')


@admin.register(SizeDef)
class SizeDefAdmin(admin.ModelAdmin):
    list_display = ('name', 'values', 'created_at')


@admin.register(Supplier)
class SupplierAdmin(admin.ModelAdmin):
    list_display = ('name', 'phone', 'whatsapp_group_link', 'created_at')


@admin.register(Workshop)
class WorkshopAdmin(admin.ModelAdmin):
    list_display = ('name', 'phone', 'workshop_type', 'whatsapp_group_link', 'created_at')
    search_fields = ('name',)


@admin.register(Fabric)
class FabricAdmin(admin.ModelAdmin):
    list_display = ('name', 'unit', 'supplier_id_ref', 'created_at')
    search_fields = ('name',)


@admin.register(FabricColor)
class FabricColorAdmin(admin.ModelAdmin):
    list_display = ('fabric', 'color_code', 'color_name', 'quantity', 'reserved_quantity', 'price_per_unit')


@admin.register(FabricTransaction)
class FabricTransactionAdmin(admin.ModelAdmin):
    list_display = ('fabric', 'color', 'operation', 'amount', 'model_code_ref', 'timestamp')


@admin.register(AccessoryType)
class AccessoryTypeAdmin(admin.ModelAdmin):
    list_display = ('name', 'description')


@admin.register(Accessory)
class AccessoryAdmin(admin.ModelAdmin):
    list_display = ('code', 'name', 'type_name', 'usage_type', 'current_stock', 'min_threshold', 'custom_model_code')
    list_filter = ('usage_type', 'withdrawn_for_model')


@admin.register(AccessoryTransaction)
class AccessoryTransactionAdmin(admin.ModelAdmin):
    list_display = ('accessory_code', 'accessory_name', 'operation', 'amount', 'model_code_ref', 'timestamp')


@admin.register(PurchaseRequest)
class PurchaseRequestAdmin(admin.ModelAdmin):
    list_display = ('item_name', 'category', 'quantity', 'unit', 'status', 'purchased_price', 'supplier_name', 'created_at')
    list_filter = ('status', 'category')
    search_fields = ('item_name', 'model_code_text', 'supplier_name')


@admin.register(ModelItem)
class ModelItemAdmin(admin.ModelAdmin):
    list_display = ('model_code', 'model_type', 'status', 'target_cut_quantity', 'total_cut_pieces')
    list_filter = ('status', 'model_type')
    search_fields = ('model_code',)


@admin.register(ModelRequirement)
class ModelRequirementAdmin(admin.ModelAdmin):
    list_display = ('model', 'color', 'part_name', 'planned_quantity')


@admin.register(ModelAccessory)
class ModelAccessoryAdmin(admin.ModelAdmin):
    list_display = ('model', 'accessory_name', 'target_type', 'planned_quantity', 'unit')


@admin.register(ModelChatterNote)
class ModelChatterNoteAdmin(admin.ModelAdmin):
    list_display = ('model_item', 'author_name', 'created_at')
    search_fields = ('model_item__model_code', 'author_name', 'body')


class CuttingSpreadLayerInline(admin.TabularInline):
    model = CuttingSpreadLayer
    extra = 1


@admin.register(CuttingRecord)
class CuttingRecordAdmin(admin.ModelAdmin):
    list_display = ('model', 'spread_number', 'part_type', 'is_sub_cut', 'sub_cut_label', 'spreader_name', 'cutter_name', 'layers_count', 'pieces_per_layer', 'layer_weight', 'pieces_count', 'created_at')
    list_filter = ('is_sub_cut', 'part_type')
    inlines = [CuttingSpreadLayerInline]


@admin.register(CuttingSpreadLayer)
class CuttingSpreadLayerAdmin(admin.ModelAdmin):
    list_display = ('spread', 'color_name', 'layers_count', 'layer_weight', 'pieces_count')


@admin.register(QCRecord)
class QCRecordAdmin(admin.ModelAdmin):
    list_display = ('model', 'stage', 'color_name', 'size', 'counted_pieces', 'defect_pieces', 'checked_by')
    list_filter = ('stage', 'color_name', 'size')


@admin.register(PrintDispatch)
class PrintDispatchAdmin(admin.ModelAdmin):
    list_display = ('model', 'print_house', 'pieces_count', 'status', 'expected_delivery_date')


@admin.register(SewingDispatch)
class SewingDispatchAdmin(admin.ModelAdmin):
    list_display = ('model', 'workshop_name', 'piece_type', 'pieces_count', 'status')


@admin.register(WorkshopEvaluation)
class WorkshopEvaluationAdmin(admin.ModelAdmin):
    list_display = ('workshop_name', 'stage', 'model', 'delivery_timeliness', 'work_quality', 'finishing_quality', 'evaluated_by', 'created_at')
    list_filter = ('stage',)
    search_fields = ('workshop_name', 'model__model_code', 'evaluated_by')


@admin.register(InternalMessage)
class InternalMessageAdmin(admin.ModelAdmin):
    list_display = ('sender', 'receiver', 'content', 'is_read', 'created_at')


@admin.register(AppNotification)
class AppNotificationAdmin(admin.ModelAdmin):
    list_display = ('title', 'urgency', 'stage', 'model', 'expected_date')


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ('action', 'user_name', 'details', 'ip_address', 'timestamp')


class PackagingMaterialSizeRuleInline(admin.TabularInline):
    model = PackagingMaterialSizeRule
    extra = 0
    fields = ('size_group_name', 'consumption_per_piece', 'dimensions_spec', 'supplier', 'min_alert_threshold', 'current_stock')


@admin.register(PackagingMaterialRule)
class PackagingMaterialRuleAdmin(admin.ModelAdmin):
    list_display = ('material_key', 'name', 'unit', 'rule_mode', 'is_active', 'updated_at')
    list_filter = ('rule_mode', 'is_active')
    inlines = [PackagingMaterialSizeRuleInline]


@admin.register(PackagingMaterialSizeRule)
class PackagingMaterialSizeRuleAdmin(admin.ModelAdmin):
    list_display = ('rule', 'size_group_name', 'consumption_per_piece', 'supplier', 'min_alert_threshold', 'current_stock')
    list_filter = ('rule__material_key',)


@admin.register(PackagingMaterialTransaction)
class PackagingMaterialTransactionAdmin(admin.ModelAdmin):
    list_display = ('size_rule', 'operation', 'amount', 'timestamp', 'created_at')
    list_filter = ('operation',)


@admin.register(HRJobTitle)
class HRJobTitleAdmin(admin.ModelAdmin):
    list_display = ('title', 'department', 'client_id', 'created_at')
    list_filter = ('department',)
    search_fields = ('title',)


@admin.register(HREmployee)
class HREmployeeAdmin(admin.ModelAdmin):
    list_display = ('employee_code', 'name', 'job', 'monthly_salary', 'rule_application_mode', 'is_active')
    list_filter = ('is_active', 'rule_application_mode', 'job__department')
    search_fields = ('employee_code', 'name', 'national_id', 'phone')


@admin.register(HRAttendanceSettings)
class HRAttendanceSettingsAdmin(admin.ModelAdmin):
    list_display = ('official_start_time', 'official_end_time', 'weekly_off_day', 'month_calculation_days', 'updated_at')


@admin.register(HRAttendanceRecord)
class HRAttendanceRecordAdmin(admin.ModelAdmin):
    list_display = ('employee', 'date', 'check_in', 'check_out', 'status', 'review_status')
    list_filter = ('status', 'review_status')


@admin.register(HRUnmatchedAttendancePunch)
class HRUnmatchedAttendancePunchAdmin(admin.ModelAdmin):
    list_display = ('biometric_code', 'work_date', 'check_in', 'check_out', 'month_key', 'created_at')
    list_filter = ('month_key',)
    search_fields = ('biometric_code',)


@admin.register(HRPenalty)
class HRPenaltyAdmin(admin.ModelAdmin):
    list_display = ('employee', 'date', 'penalty_type', 'value')
    list_filter = ('penalty_type',)


@admin.register(HRLoan)
class HRLoanAdmin(admin.ModelAdmin):
    list_display = ('employee', 'date', 'amount')
    search_fields = ('employee__name', 'employee__employee_code')


@admin.register(HRPayrollSnapshot)
class HRPayrollSnapshotAdmin(admin.ModelAdmin):
    list_display = ('month', 'is_locked', 'locked_by', 'locked_at')
    list_filter = ('is_locked',)
    search_fields = ('month', 'locked_by')


@admin.register(AccountingSeason)
class AccountingSeasonAdmin(admin.ModelAdmin):
    list_display = ('name', 'start_date', 'end_date', 'status', 'is_current', 'closed_at', 'created_at')
    list_filter = ('status', 'is_current')
    search_fields = ('name', 'notes')


@admin.register(CustomerSeasonOpeningBalance)
class CustomerSeasonOpeningBalanceAdmin(admin.ModelAdmin):
    list_display = ('season', 'customer', 'opening_balance', 'carried_from_season', 'created_at')
    list_filter = ('season',)
    search_fields = ('customer__name', 'season__name')


@admin.register(Customer)
class CustomerAdmin(admin.ModelAdmin):
    list_display = ('name', 'discount_percentage', 'phone', 'is_active', 'created_at')
    list_filter = ('is_active',)
    search_fields = ('name', 'phone', 'address')


class InvoiceItemInline(admin.TabularInline):
    model = InvoiceItem
    extra = 0


@admin.register(Invoice)
class InvoiceAdmin(admin.ModelAdmin):
    list_display = ('invoice_number', 'customer', 'invoice_date', 'subtotal', 'discount_percentage', 'total_amount', 'status', 'created_at')
    list_filter = ('status', 'invoice_date')
    search_fields = ('invoice_number', 'customer__name')
    inlines = [InvoiceItemInline]


@admin.register(PaymentCollectionBatch)
class PaymentCollectionBatchAdmin(admin.ModelAdmin):
    list_display = ('batch_number', 'season', 'collection_date', 'collector_name', 'total_count', 'total_amount', 'created_by', 'created_at')
    list_filter = ('season', 'collection_date')
    search_fields = ('batch_number', 'collector_name', 'notes')


@admin.register(CustomerPayment)
class CustomerPaymentAdmin(admin.ModelAdmin):
    list_display = ('payment_number', 'customer', 'payment_date', 'amount', 'payment_method', 'reference_number', 'status', 'created_at')
    list_filter = ('status', 'payment_method', 'payment_date')
    search_fields = ('payment_number', 'customer__name', 'reference_number')


class SalesReturnItemInline(admin.TabularInline):
    model = SalesReturnItem
    extra = 0


@admin.register(SalesReturnInvoice)
class SalesReturnInvoiceAdmin(admin.ModelAdmin):
    list_display = ('return_number', 'customer', 'return_date', 'subtotal', 'discount_percentage', 'total_amount', 'status', 'created_at')
    list_filter = ('status', 'return_date')
    search_fields = ('return_number', 'customer__name')
    inlines = [SalesReturnItemInline]


@admin.register(CustomerCheque)
class CustomerChequeAdmin(admin.ModelAdmin):
    list_display = ('cheque_number', 'drawer_name', 'received_from_customer', 'amount', 'due_date', 'status', 'manual_collection_status', 'season', 'created_at')
    list_filter = ('status', 'manual_collection_status', 'season')
    search_fields = ('cheque_number', 'drawer_name', 'bank_name', 'received_from_customer__name', 'endorsed_to_name')


@admin.register(BadChequeDrawer)
class BadChequeDrawerAdmin(admin.ModelAdmin):
    list_display = ('drawer_name', 'drawer_name_normalized', 'is_active', 'created_by', 'created_at')
    list_filter = ('is_active',)
    search_fields = ('drawer_name', 'drawer_name_normalized', 'risk_note')


@admin.register(CustomerAdjustment)
class CustomerAdjustmentAdmin(admin.ModelAdmin):
    list_display = ('adjustment_number', 'customer', 'season', 'adjustment_type', 'adjustment_date', 'amount', 'status', 'created_at')
    list_filter = ('adjustment_type', 'status', 'season', 'adjustment_date')
    search_fields = ('adjustment_number', 'customer__name', 'notes')


@admin.register(DashboardAlertState)
class DashboardAlertStateAdmin(admin.ModelAdmin):
    list_display = ('alert_key', 'category', 'status', 'snooze_until', 'updated_by_name', 'updated_at')
    list_filter = ('category', 'status')
    search_fields = ('alert_key', 'action_note', 'updated_by_name')


class ChatMembershipInline(admin.TabularInline):
    model = ChatMembership
    extra = 0


@admin.register(ChatConversation)
class ChatConversationAdmin(admin.ModelAdmin):
    list_display = ('id', 'conversation_type', 'title', 'created_by_name', 'last_message_at', 'created_at')
    list_filter = ('conversation_type',)
    search_fields = ('title', 'created_by_name')
    inlines = [ChatMembershipInline]


@admin.register(ChatMembership)
class ChatMembershipAdmin(admin.ModelAdmin):
    list_display = ('conversation', 'user_key', 'user_name', 'is_admin', 'last_read_at', 'joined_at')
    list_filter = ('is_admin',)
    search_fields = ('user_key', 'user_name')


@admin.register(ChatMessage)
class ChatMessageAdmin(admin.ModelAdmin):
    list_display = ('id', 'conversation', 'sender_name', 'message_type', 'audio_duration_seconds', 'is_deleted', 'purge_after', 'created_at')
    list_filter = ('message_type', 'is_deleted')
    search_fields = ('sender_name', 'content')


@admin.register(ChatRing)
class ChatRingAdmin(admin.ModelAdmin):
    list_display = ('id', 'sender_name', 'target_name', 'is_dismissed', 'expires_at', 'created_at')
    list_filter = ('is_dismissed',)
    search_fields = ('sender_name', 'target_name')


@admin.register(UserPresence)
class UserPresenceAdmin(admin.ModelAdmin):
    list_display = ('user_key', 'user_name', 'last_seen_at', 'typing_conversation_id', 'typing_mode', 'typing_updated_at')
    list_filter = ('typing_mode',)
    search_fields = ('user_key', 'user_name')


@admin.register(ModelRoutingGroup)
class ModelRoutingGroupAdmin(admin.ModelAdmin):
    list_display = ('id', 'model_item', 'name', 'garment_type', 'sort_order')
    list_filter = ('garment_type',)
    search_fields = ('name', 'model_item__model_code')


@admin.register(ModelRoutingPiece)
class ModelRoutingPieceAdmin(admin.ModelAdmin):
    list_display = ('id', 'model_item', 'group', 'name', 'sort_order', 'current_step_index')
    search_fields = ('name', 'model_item__model_code', 'group__name')


@admin.register(ModelRoutingStep)
class ModelRoutingStepAdmin(admin.ModelAdmin):
    list_display = ('id', 'piece', 'step_index', 'stage_key', 'cycle_number', 'label')
    list_filter = ('stage_key',)
    search_fields = ('piece__name', 'piece__model_item__model_code', 'label')
