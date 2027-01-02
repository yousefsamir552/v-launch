export type SystemSectionKey =
  | 'fabric_warehouse'
  | 'accessories_warehouse'
  | 'production_warehouse'
  | 'purchase_requests'
  | 'design'
  | 'cutting'
  | 'qc'
  | 'printing'
  | 'sewing'
  | 'assembly_packaging'
  | 'models_tracking'
  | 'reports';

/** التبويبات المستقلة لقسم الموارد البشرية. */
export type HRSectionKey =
  | 'jobs'
  | 'employees'
  | 'attendance'
  | 'rules'
  | 'loans'
  | 'penalties'
  | 'payroll'
  | 'reports';

export const HR_SECTION_KEYS: HRSectionKey[] = [
  'jobs',
  'employees',
  'attendance',
  'rules',
  'loans',
  'penalties',
  'payroll',
  'reports'
];

/** ربط كل تبويب HR بمفتاح الصلاحية الخاص به. */
export const HR_SECTION_PERM_MAP: Record<HRSectionKey, string> = {
  jobs: 'hr_jobs',
  employees: 'hr_employees',
  attendance: 'hr_attendance',
  rules: 'hr_rules',
  loans: 'hr_loans',
  penalties: 'hr_penalties',
  payroll: 'hr_payroll',
  reports: 'hr_reports'
};

/** المراحل الست المستقلة لقسم «جاهزية الموديلات». */
export type ReadinessStageKey =
  | 'print'
  | 'sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dest';

export const READINESS_STAGE_KEYS: ReadinessStageKey[] = [
  'print',
  'sewing',
  'finishing',
  'ironing',
  'packaging',
  'dest'
];

export const READINESS_STAGE_PERM_MAP: Record<ReadinessStageKey, keyof RolePermissions> = {
  print: 'readiness_print',
  sewing: 'readiness_sewing',
  finishing: 'readiness_finishing',
  ironing: 'readiness_ironing',
  packaging: 'readiness_packaging',
  dest: 'readiness_dest'
};

/**
 * الرتب الهرمية الصارمة:
 * 0 = Sudo (محصورة في حساب الطوارئ)، 1 = إدارة عليا، 2 = إشرافية، 3 = عام.
 */
export type RankLevel = 0 | 1 | 2 | 3;

export interface RankOption {
  value: RankLevel;
  label: string;
  description: string;
}

export interface RolePermissions {
  // Section access permissions (View / Edit)
  fabric_warehouse_view: boolean;
  fabric_warehouse_edit: boolean;
  accessories_warehouse_view: boolean;
  accessories_warehouse_edit: boolean;
  production_warehouse_view: boolean;
  production_warehouse_edit: boolean;
  purchase_requests_view: boolean;
  purchase_requests_edit: boolean;
  design_view: boolean;
  design_edit: boolean;
  cutting_view: boolean;
  cutting_edit: boolean;
  qc_view: boolean;
  qc_edit: boolean;
  printing_view: boolean;
  printing_edit: boolean;
  sewing_view: boolean;
  sewing_edit: boolean;
  assembly_packaging_view: boolean;
  assembly_packaging_edit: boolean;
  models_tracking_view: boolean;
  models_tracking_edit: boolean;
  reports_view: boolean;
  reports_edit: boolean;

  // Fine-grained financial permissions (صلاحية مستقلة لكل قسم)
  view_fabric_prices: boolean;
  edit_fabric_prices: boolean;
  view_accessory_prices: boolean;
  edit_accessory_prices: boolean;
  view_printing_prices: boolean;
  edit_printing_prices: boolean;
  view_sewing_prices: boolean;
  edit_sewing_prices: boolean;
  view_assembly_prices: boolean;
  edit_assembly_prices: boolean;

  // Warehouse WhatsApp dispatch permissions
  send_whatsapp_requests: boolean;

  // Internal messaging permission
  send_internal_messages: boolean;

  // Dynamic administrative permissions (Task 2 - no longer Sudo-exclusive)
  manage_permissions?: boolean;
  manage_users?: boolean;
  manage_suppliers?: boolean;
  manage_sizes?: boolean;
  view_audit_logs?: boolean;

  // Human Resources (HR) section permission
  can_manage_hr?: boolean;

  // Granular per-tab HR permissions
  hr_jobs?: boolean;
  hr_employees?: boolean;
  hr_attendance?: boolean;
  hr_rules?: boolean;
  hr_loans?: boolean;
  hr_penalties?: boolean;
  hr_payroll?: boolean;
  hr_reports?: boolean;

  // Global Site Settings permissions (Task 3)
  view_global_settings?: boolean;
  edit_header_settings?: boolean;
  edit_message_templates?: boolean;

  // Department-specific Notes permissions (Task 4)
  can_add_design_notes?: boolean;
  can_add_cutting_notes?: boolean;
  can_add_qc_before_print_notes?: boolean;
  can_add_qc_after_print_notes?: boolean;
  can_add_sewing_notes?: boolean;
  can_add_printing_notes?: boolean;

  // Granular Model Readiness permissions (جاهزية الموديلات — 6 مراحل مستقلة)
  readiness_print?: boolean;
  readiness_sewing?: boolean;
  readiness_finishing?: boolean;
  readiness_ironing?: boolean;
  readiness_packaging?: boolean;
  readiness_dest?: boolean;

  // Dedicated permission to view previous / completed models inside sections
  previous_models_view?: boolean;

  // Dedicated permission to customize navigation & UI layout (cards mode, accordion, layout)
  customize_navigation?: boolean;

  // Dedicated permission for Model Stage History / Undo (سجل المراحل والتراجع)
  model_stage_rollback?: boolean;

  // Dedicated permission for Model Secondary Requirements (التصوير / الباركود / الكروت)
  model_secondary_requirements?: boolean;

  // Phase 1: Dozens Packing & Finished Goods Warehouse permissions
  dozens_packing?: boolean;
  finished_goods_warehouse?: boolean;
  manage_finished_goods_prices?: boolean;

  // Phase 2: Accounting Section permissions (enabled by default for sudo only)
  accounting_customers?: boolean;
  accounting_invoices?: boolean;
  accounting_cancel_invoice?: boolean;

  // Executive Morning Dashboard & High-Privilege Model Costing/Profitability Report
  executive_dashboard?: boolean;
  view_model_costing_profitability?: boolean;

  // Unified Tasks Hub (قائمة المهام — 5 صلاحيات دقيقة)
  tasks_personal?: boolean;
  tasks_automated?: boolean;
  tasks_delegated?: boolean;
  tasks_delegate?: boolean;
  tasks_require_approval?: boolean;

  // Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات)
  material_anomaly_alerts?: boolean;
  material_anomaly_resolve?: boolean;

  // Manual Accessories Readiness Confirmation (تأكيد جاهزية إكسسوارات الموديل للمكن)
  confirm_accessories_ready?: boolean;

  // Periodic Physical Fabric Cycle Count / Scale Stocktake (الجرد الفعلي لمخزن القماش)
  fabric_cycle_count?: boolean;

  // Periodic Physical Accessories Cycle Count (الجرد الفعلي لمخزن الإكسسوارات)
  accessory_cycle_count?: boolean;
}

export type NavigationMode = 'sidebar' | 'cards';

export type SettingsLayoutMode = 'auto' | 'sidebar_swap' | 'card_hub';

export type CardsLayoutItem =
  | { kind: 'card'; id: string; tabId: string }
  | { kind: 'spacer'; id: string }
  | { kind: 'divider'; id: string; label?: string };

export interface CardsLayoutGroup {
  id: string;
  title: string;
  items: CardsLayoutItem[];
}

export interface CardsLayoutConfig {
  version?: number;
  groups: CardsLayoutGroup[];
}

export interface UIPreferences {
  nav_mode: NavigationMode;
  sidebar_collapsed: boolean;
  accordion_mode: boolean;
  cards_layout: CardsLayoutConfig | null;
  settings_layout_mode: SettingsLayoutMode;
  production_speed_monitors?: SavedProductionSpeedMonitor[];
}

export const DEFAULT_UI_PREFERENCES: UIPreferences = {
  nav_mode: 'sidebar',
  sidebar_collapsed: false,
  accordion_mode: true,
  cards_layout: null,
  settings_layout_mode: 'auto',
  production_speed_monitors: []
};

/**
 * عنصر داخل مجموعة إكسسوارات جاهزة.
 * `piece_consumption` = استهلاك القطعة الواحدة من هذا الإكسسوار.
 */
export interface AccessoryGroupItem {
  accessory_id: string;
  piece_consumption: number;
}

/**
 * مجموعة أدوات/إكسسوارات جاهزة (مثل: تيكتات بيبي مقاسات 2-5)
 * تُضاف كلها لبنود الموديل بضغطة واحدة وبكميات محسوبة تلقائياً.
 */
export interface AccessoryGroup {
  id: string;
  name: string;
  description?: string;
  items: AccessoryGroupItem[];
}

export type AccessoryGroupResolutionAction =
  | 'detach_keep_accessories'
  | 'remove_and_refund';

export interface AccessoryGroupUsageAccessory {
  id: string;
  pk?: number;
  accessory_id: string;
  accessory_name: string;
  quantity_per_piece: number;
  planned_quantity: number;
  is_issued: boolean;
  issued_quantity: number;
  unit: string;
}

export interface AccessoryGroupUsageModel {
  model_id: string;
  model_pk?: number;
  model_code: string;
  model_name: string;
  stage: string;
  accessories_count: number;
  has_issued_stock: boolean;
  accessories: AccessoryGroupUsageAccessory[];
}

export interface AccessoryGroupUsageResponse {
  group_id: string;
  group_name: string;
  is_in_use: boolean;
  models: AccessoryGroupUsageModel[];
}

export interface AccessoryGroupResolveDeleteResponse {
  status: string;
  group_id: string;
  group_name: string;
  detached_models?: Array<{ model_id: string; model_code: string; accessories_count: number }>;
  removed_models?: Array<{
    model_id: string;
    model_code: string;
    accessories_removed: number;
    refunded_quantity: number;
  }>;
  total_refunded_quantity?: number;
  accessory_groups?: AccessoryGroup[];
}

export interface GlobalSiteSettings {
  id?: string;
  site_name: string;
  logo: string;
  company_name?: string;
  company_subtitle?: string;
  company_logo?: string;
  company_logo_dark?: string;
  company_logo_url?: string;
  company_logo_light_url?: string;
  company_logo_dark_url?: string;
  has_light_logo?: boolean;
  has_dark_logo?: boolean;
  company_phone?: string;
  company_address?: string;
  footer_title: string;
  copyright_text: string;
  whatsapp_supplier_template: string;
  default_sewing_instructions: string;
  internal_message_templates: string[];
  favorite_accessory_ids?: string[];
  cheque_alert_days_before?: number;
  /** مجموعات الإكسسوارات الجاهزة للإضافة السريعة في شاشة التصميم. */
  accessory_groups?: AccessoryGroup[];
  /** تارجتات أقسام الإنتاج (يومي / شهري): { cutting: { daily, monthly }, ... } */
  department_targets?: DepartmentTargetsMap;
  /** حد التنبيه الأدنى لمخزن القماش (محفوظ في قاعدة البيانات). */
  fabric_alert_threshold?: number;
  updated_by?: string;
  updated_at?: string;
}

export interface CustomRole {
  id: string;
  name: string;
  description: string;
  permissions: RolePermissions;
  /** صلاحيات الإشعارات التفصيلية (14 قناة في 4 فئات، منفصلة عن مصفوفة الصلاحيات 87/87). */
  notification_permissions?: Partial<Record<import('../utils/notificationPermissionsCatalog').NotificationPermissionKey, boolean>>;
  /** الصلاحيات التي يحق لحاملي هذا الدور منحها/تفويضها للغير. */
  delegatable_permissions?: string[];
  users_count?: number;
  created_at?: string;
  /** الرتبة الهرمية للدور (0 محصورة في sudo). */
  rank_level?: number;
  rank_label?: string;
}

export type PermissionLevel = 'view' | 'edit';
export type UserRole = 'sudo' | 'owner' | 'staff' | string;

export interface UserPermissions {
  warehouse?: PermissionLevel;
  design?: PermissionLevel;
  cutting?: PermissionLevel;
  qc?: PermissionLevel;
  printing?: PermissionLevel;
  sewing?: PermissionLevel;
  assembly_packaging?: PermissionLevel;
  models_tracking?: PermissionLevel;
  fabric_warehouse?: PermissionLevel;
  accessories_warehouse?: PermissionLevel;
  production_warehouse?: PermissionLevel;
  purchase_requests?: PermissionLevel;
  reports?: PermissionLevel;

  // Specific fine-grained overrides if applicable (any permission can be granted directly to a user)
  view_fabric_prices?: boolean;
  edit_fabric_prices?: boolean;
  view_accessory_prices?: boolean;
  edit_accessory_prices?: boolean;
  view_printing_prices?: boolean;
  edit_printing_prices?: boolean;
  view_sewing_prices?: boolean;
  edit_sewing_prices?: boolean;
  view_assembly_prices?: boolean;
  edit_assembly_prices?: boolean;
  send_whatsapp_requests?: boolean;
  send_internal_messages?: boolean;

  // Administrative & Settings overrides
  manage_permissions?: boolean;
  manage_users?: boolean;
  manage_suppliers?: boolean;
  manage_sizes?: boolean;
  view_audit_logs?: boolean;
  can_manage_hr?: boolean;
  view_global_settings?: boolean;
  edit_header_settings?: boolean;
  edit_message_templates?: boolean;

  // Section Notes overrides
  can_add_design_notes?: boolean;
  can_add_cutting_notes?: boolean;
  can_add_qc_before_print_notes?: boolean;
  can_add_qc_after_print_notes?: boolean;
  can_add_sewing_notes?: boolean;
  can_add_printing_notes?: boolean;

  // Model Readiness overrides
  readiness_print?: boolean;
  readiness_sewing?: boolean;
  readiness_finishing?: boolean;
  readiness_ironing?: boolean;
  readiness_packaging?: boolean;
  readiness_dest?: boolean;

  // Previous / Completed models visibility override
  previous_models_view?: boolean;

  // Navigation & UI customization override
  customize_navigation?: boolean;

  // Model Stage History / Undo rollback override
  model_stage_rollback?: boolean;

  // Model Secondary Requirements override
  model_secondary_requirements?: boolean;

  // Phase 1: Dozens Packing & Finished Goods Warehouse overrides
  dozens_packing?: boolean;
  finished_goods_warehouse?: boolean;
  manage_finished_goods_prices?: boolean;

  [key: string]: any;
}

export interface User {
  id: string;
  username: string;
  real_name: string;
  password?: string;
  phone?: string;
  avatar?: string;
  ui_preferences?: Partial<UIPreferences>;
  role: string;
  role_id?: string;
  is_sudo?: boolean;
  permissions: UserPermissions;
  /** تخصيص قنوات الإشعارات للموظف (null = وراثة إشعارات الدور تلقائياً). */
  custom_notification_permissions?: Partial<Record<import('../utils/notificationPermissionsCatalog').NotificationPermissionKey, boolean>> | null;
  /** قنوات الإشعارات الفعلية المحسوبة للمستخدم من السيرفر. */
  effective_notification_permissions?: Record<import('../utils/notificationPermissionsCatalog').NotificationPermissionKey, boolean>;
  /** الصلاحيات التي يحق لهذا المستخدم منحها/تفويضها لغيره. */
  delegatable_permissions?: string[];
  /** معرّف واسم المدير الذي أنشأ هذا الحساب. */
  created_by?: string | null;
  created_by_name?: string;
  is_active: boolean;
  last_active?: string;
  last_seen?: string;
  /** الرتبة الهرمية للمستخدم (0 محصورة في sudo). */
  rank_level?: number;
  rank_label?: string;
}

export interface AuditLogChange {
  field: string;
  label: string;
  old: string;
  new: string;
}

export interface AuditLog {
  id: string;
  userId?: string;
  userName: string;
  userFullName?: string;
  section?: string;
  actionType?: string;
  action: string;
  targetName?: string;
  details: string;
  changes?: AuditLogChange[];
  ip_address: string;
  timestamp: string;
}

export interface AuditLogFilters {
  search?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  hourFrom?: string;
  hourTo?: string;
  user?: string;
  section?: string;
  actionType?: string;
  ipAddress?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditLogFilterUser {
  id: string;
  name: string;
  username?: string;
}

export interface AuditLogFilterActionType {
  key: string;
  label: string;
}

export interface AuditLogFiltersMeta {
  users: AuditLogFilterUser[];
  sections: string[];
  actionTypes: AuditLogFilterActionType[];
  ipAddresses: string[];
}

export interface AuditLogListResponse {
  count: number;
  next: string | null;
  previous: string | null;
  results: AuditLog[];
}

export interface SizeDef {
  id: string;
  name: string;
  values: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  whatsapp_group_link?: string;
}

export type WorkshopType = 'printing' | 'embroidery' | 'sewing' | 'finishing' | 'ironing' | 'packaging';

export const WORKSHOP_TYPE_KEYS: WorkshopType[] = [
  'printing',
  'embroidery',
  'sewing',
  'finishing',
  'ironing',
  'packaging'
];

export const WORKSHOP_TYPE_LABELS: Record<WorkshopType, string> = {
  printing: 'مطبعة',
  embroidery: 'تطريز',
  sewing: 'ورشة مكن / خياطة',
  finishing: 'ورشة تشطيب',
  ironing: 'ورشة مكواة',
  packaging: 'ورشة تعبئة وتغليف'
};

export interface Workshop {
  id: string;
  name: string;
  phone: string;
  whatsapp_group_link?: string;
  workshop_type: WorkshopType[];
  workshop_type_labels?: string[];
  notes?: string;
}

export type FabricUnit = 'توب' | 'كيلو' | 'متر';

export type FabricIntendedPart = 'all' | 'shirt' | 'pants' | 'jacket';

export const FABRIC_INTENDED_PART_LABELS: Record<FabricIntendedPart, string> = {
  all: 'عام / مشترك',
  shirt: 'تيشيرت / قطعة علوية',
  pants: 'بنطلون / قطعة سفلية',
  jacket: 'جاكيت / سويتشيرت'
};

export interface Fabric {
  id: string;
  name: string;
  description: string;
  unit: FabricUnit;
  supplier_id?: string;
  intended_part?: FabricIntendedPart;
  image?: string;
  image_thumb?: string;
  is_deleted?: boolean;
}

export interface FabricColor {
  id: string;
  fabric_id: string;
  color_code: string;
  color_name: string;
  hex_code: string;
  supplier_id?: string;
  own_supplier_id?: string;
  supplier_name?: string;
  // يُعاد null لمن لا يملك صلاحية عرض أسعار الأقمشة.
  price_per_unit: number | null;
  quantity: number;
  reserved_quantity: number;
}

export interface FabricTransaction {
  id: string;
  color_id: string;
  fabric_id: string;
  model_id?: string;
  model_code_ref?: string;
  notes?: string;
  /** defect = عيوب قماش مسجلة أثناء قص/إرجاع الفائض (لا تُضاف للرصيد). */
  operation: 'add' | 'deduct' | 'defect';
  amount: number;
  timestamp: string;
  /** سعر الوحدة التاريخي وقت الحركة — يُعاد null لمن لا يملك صلاحية عرض أسعار الخامات. */
  unit_price_snapshot?: number | null;
  /** المورد المرتبط بالحركة (اختياري، للتوافق مع السجلات القديمة). */
  supplier_id?: string | null;
}

export type ModelStatus =
  | 'مرحلة التصميم'
  | 'تصميم'
  | 'في القص'
  | 'جاري القص'
  | 'العد قبل الطباعة'
  | 'فرز قبل الطباعة'
  | 'جاهز للطباعة / التجميع'
  | 'جاهز للمطبعة'
  | 'مرسل للمطبعة'
  | 'في المطبعة'
  | 'العد بعد الطباعة'
  | 'في قسم المكن'
  | 'العد بعد المكن'
  | 'في التشطيب'
  | 'في المكواة'
  | 'في التعبئة والتغليف'
  | 'جاهز للدَست'
  | 'مخزن الإنتاج التام'
  | 'مكتمل الإنتاج'
  | 'فرز وكنترول';

export interface ModelTimelineEvent {
  id?: string;
  stage: string;
  title?: string;
  description?: string;
  user_name?: string;
  timestamp: string;
  details?: Record<string, any>;
  notes?: string;
  user?: string;
}

export interface DesignModel {
  id: string;
  model_code: string;
  image: string;
  image_thumb?: string;
  model_type: string;
  factory?: string | null;
  factory_id?: string | null;
  factory_name?: string;
  factory_logo_url?: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  status: ModelStatus;
  size_category_id?: string;
  main_marker_url: string;
  print_marker_url: string;

  // Quantities & Operations
  target_cut_quantity: number;
  actual_cut_count?: number;
  total_cut_pieces?: number;
  cutter_name?: string;
  spreader_name?: string;
  count_before_print?: number;
  count_after_print?: number;
  count_after_sewing?: number;

  // Per-part tracking (تيشرت / بنطلون / جاكيت / قطعة واحدة)
  garment_parts?: GarmentPart[];
  garment_composition?: GarmentComposition;
  parts?: GarmentPart[];
  part_stages?: Partial<Record<GarmentPart, PartStage>>;
  part_stages_detail?: Record<string, PartStageInfo>;
  cut_summary?: Partial<Record<GarmentPart, number>>;
  qc_summary?: Partial<Record<GarmentPart, number>>;
  sewing_available?: Partial<Record<GarmentPart, number>>;
  completed_sets?: number;
  /** الأطقم التامة الفعلية بعد خصم قطع عينة التصوير المحتجزة. */
  finished_good_sets?: number;
  /** عدد قطع عينة التصوير المرسلة ولم تُسترجع بعد (مخصومة مؤقتاً). */
  photography_outstanding_qty?: number;
  cut_shirt_pieces?: number;
  cut_pants_pieces?: number;
  cut_jacket_pieces?: number;
  qc_shirt_pieces?: number;
  qc_pants_pieces?: number;
  qc_jacket_pieces?: number;
  print_house_name?: string;
  print_house?: string;
  print_cost?: number | null;
  withdrawn_fabric_qty?: number;
  marker_length?: number;
  marker_shirt_length?: number;
  marker_pants_length?: number;

  // Expected Delivery & Workshop tracking
  print_expected_date?: string;
  sewing_workshop?: string;
  sewing_expected_date?: string;
  sewing_pieces_count?: number;

  // Split sewing independent tracking for Shirt & Pants
  sewing_shirt_workshop?: string;
  sewing_shirt_expected_date?: string;
  sewing_shirt_status?: SewingDispatchStatus;
  sewing_shirt_pieces?: number;

  sewing_pants_workshop?: string;
  sewing_pants_expected_date?: string;
  sewing_pants_status?: SewingDispatchStatus;
  sewing_pants_pieces?: number;

  // Design & Split operating notes
  design_notes?: string;
  notes_shirt: string;
  notes_pants: string;
  notes_jacket?: string;

  colored_at?: string;
  cut_at?: string;
  created_at: string;
  is_deleted: boolean;
  routing_mode?: ModelRoutingMode;
  routing_groups?: ModelRoutingGroup[];
  routing_pieces?: ModelRoutingPieceSummary[];
  routing_pieces_summary?: ModelRoutingPieceSummary[];
  routing_cutting_units?: ModelRoutingCuttingUnit[];
  routing_sewing_units?: ModelRoutingSewingUnits;
  routing_live_tracker?: ModelRoutingLiveTracker;
  /** مهام موكلة نشطة توقف تقدم هذا الموديل عند مرحلة أو خطوة خط سير معينة. */
  active_stage_holds?: ModelStageHoldSummary[];
  /** Manual Accessories Readiness Confirmation & Sewing Entry Soft-Gate */
  accessories_ready_for_sewing?: boolean;
  accessories_ready_confirmed_by?: string;
  accessories_ready_confirmed_at?: string | null;
  entered_sewing_without_accessories_confirmation?: boolean;
  sewing_accessories_override_by?: string;
  sewing_accessories_override_at?: string | null;
  sewing_accessories_override_reason?: string;
  timeline?: ModelTimelineEvent[];
  accessories?: ModelAccessory[];
  fabric_dispositions?: CuttingFabricDispositionItem[];
}

export type Model = DesignModel;

// --- Dynamic Visual Production Routing (خط سير الموديل الديناميكي) ---
export type ModelRoutingMode = 'legacy' | 'custom';

export type RoutingStageKey =
  | 'design'
  | 'cutting'
  | 'qc_before_print'
  | 'printing'
  | 'qc_after_print'
  | 'sewing'
  | 'qc_after_sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dozens';

export interface RoutingCanvasNode {
  id: string;
  stage_key: RoutingStageKey;
  x: number;
  y: number;
}

export interface RoutingCanvasEdge {
  id: string;
  from: string;
  to: string;
  is_loop: boolean;
  loop_count: number;
}

export interface RoutingCanvasLayout {
  nodes: RoutingCanvasNode[];
  edges: RoutingCanvasEdge[];
}

export interface ModelRoutingStep {
  id?: number;
  step_index: number;
  stage_key: RoutingStageKey;
  cycle_number: number;
  source_node_id: string;
  label: string;
}

export interface ModelRoutingGroup {
  id: number | string;
  temp_id?: string;
  name: string;
  garment_type: string;
  sort_order: number;
  piece_ids?: number[];
  piece_names?: string[];
  cut_pieces?: number;
  spreads_count?: number;
  is_cutting_completed?: boolean;
}

export interface ModelRoutingPiece {
  id?: number | string;
  group_id: number | string | null;
  group_name?: string;
  name: string;
  sort_order: number;
  current_step_index?: number;
  canvas_layout: RoutingCanvasLayout;
  steps?: ModelRoutingStep[];
}

export interface ModelRoutingPieceSummary {
  id: number;
  name: string;
  group_id: number | null;
  group_name: string;
  group_garment_type?: string;
  sort_order: number;
  current_step_index: number;
  current_stage_key?: RoutingStageKey | 'completed';
  current_cycle_number?: number;
  current_step_label?: string;
  is_completed?: boolean;
  expected_quantity?: number;
  steps_count: number;
  stage_keys: RoutingStageKey[];
  steps?: ModelRoutingStep[];
}

export interface ModelRoutingCuttingUnit {
  unit_type: 'group' | 'piece';
  unit_key: string;
  id: number;
  routing_group_id: number | null;
  routing_piece_id: number | null;
  name: string;
  garment_type: string;
  sort_order: number;
  piece_ids: number[];
  piece_names: string[];
  cut_pieces: number;
  spreads_count: number;
  is_cutting_completed: boolean;
}

export interface ModelRoutingSewingReadyUnit {
  unit_type: 'group' | 'piece';
  unit_key: string;
  id: number;
  routing_group_id: number | null;
  routing_piece_id: number | null;
  name: string;
  garment_type: string;
  sort_order: number;
  piece_ids: number[];
  piece_names: string[];
  piece_quantities?: Array<{
    piece_id: number;
    piece_name: string;
    quantity: number;
  }>;
  available_quantity: number;
  already_sent: number;
  remaining_quantity: number;
  has_open_dispatch: boolean;
  is_converged: boolean;
}

export interface ModelRoutingSewingWaitingPiece {
  piece_id: number;
  name: string;
  current_stage_key: RoutingStageKey | 'completed';
  current_stage_label?: string;
  current_step_label: string;
  current_cycle_number: number;
  current_step_index?: number;
  steps_count?: number;
  expected_quantity: number;
}

export interface ModelRoutingSewingWaitingGroup {
  routing_group_id: number;
  name: string;
  garment_type: string;
  sort_order: number;
  total_pieces_count: number;
  ready_pieces_count: number;
  ready_pieces: ModelRoutingSewingWaitingPiece[];
  pending_pieces: ModelRoutingSewingWaitingPiece[];
}

export interface ModelRoutingSewingUnits {
  ready_units: ModelRoutingSewingReadyUnit[];
  waiting_groups: ModelRoutingSewingWaitingGroup[];
  in_sewing_units?: ModelRoutingSewingReadyUnit[];
}

export interface ModelRoutingLivePieceStep {
  step_index: number;
  stage_key: RoutingStageKey | string;
  cycle_number: number;
  label: string;
  status: 'completed' | 'current' | 'upcoming';
}

export interface ModelRoutingLivePiece {
  piece_id: number;
  piece_name: string;
  group_id: number | null;
  group_name: string;
  current_step_index: number;
  raw_step_index?: number;
  completed_steps?: number;
  total_steps: number;
  progress_pct: number;
  current_stage_key: RoutingStageKey | 'completed';
  current_stage_label: string;
  current_step_label: string;
  cycle_number: number;
  is_completed: boolean;
  status: 'completed' | 'in_progress' | 'ready';
  status_label: string;
  active_workshop?: string;
  waiting_for_siblings?: boolean;
  waiting_sibling_names?: string[];
  expected_quantity: number;
  steps?: ModelRoutingLivePieceStep[];
}

export interface ModelRoutingLiveGroup {
  group_id: number;
  group_name: string;
  garment_type: string;
  is_converged_for_sewing: boolean;
  is_waiting_for_convergence?: boolean;
  ready_for_sewing_count?: number;
  pending_for_sewing_names?: string[];
  active_sewing_workshop?: string;
  is_completed: boolean;
  progress_pct: number;
  pieces: ModelRoutingLivePiece[];
}

export interface ModelRoutingLiveTracker {
  total_pieces: number;
  completed_pieces: number;
  overall_progress_pct: number;
  groups: ModelRoutingLiveGroup[];
  standalone_pieces: ModelRoutingLivePiece[];
  pieces: ModelRoutingLivePiece[];
}

export interface ModelRoutingPayload {
  groups: Array<{
    temp_id?: string;
    id?: number | string;
    name: string;
    garment_type: string;
    sort_order: number;
  }>;
  pieces: Array<{
    name: string;
    group_id: number | string | null;
    sort_order: number;
    canvas_layout: RoutingCanvasLayout;
  }>;
}

export interface ModelRoutingResponse {
  model_id: string;
  model_code: string;
  routing_mode: ModelRoutingMode;
  groups: ModelRoutingGroup[];
  pieces: ModelRoutingPiece[];
}

export interface RoutingConversionPreviewPiece {
  piece_index: number;
  piece_name: string;
  group_name: string;
  total_steps: number;
  allowed_steps: ModelRoutingStep[];
  all_steps: ModelRoutingStep[];
  default_step_index: number;
}

export interface RoutingConversionPreviewResponse {
  model_id: string;
  model_code: string;
  routing_mode: ModelRoutingMode;
  is_legacy_with_progress: boolean;
  highest_reached_stage: RoutingStageKey | 'completed';
  highest_reached_stage_label: string;
  highest_stage_rank: number;
  consumed_summary: {
    fabric_kg_used: number;
    spreads_count: number;
    issued_accessories_count: number;
    qc_records_count: number;
    print_dispatches_count: number;
    sewing_dispatches_count: number;
  };
  pieces: RoutingConversionPreviewPiece[];
}

export interface RoutingConversionExecutePayload {
  mode: 'reset_and_refund' | 'preserve_and_place';
  routing_payload: ModelRoutingPayload;
  piece_placements?: Array<{
    piece_index: number;
    piece_name: string;
    target_step_index: number;
  }>;
}

export type CuttingFabricDispositionType = 'trims_details' | 'cutting_waste';

export interface CuttingFabricDispositionItem {
  id: number;
  model_id: number;
  fabric_color_id: string;
  fabric_color_pk: number;
  disposition_type: CuttingFabricDispositionType;
  disposition_type_label: string;
  weight_kg: number;
  note: string;
  created_by: string;
  created_at: string;
}

export interface FabricCycleCountItem {
  id: number;
  session_id: number;
  fabric_color_id: string;
  fabric_color_pk: number;
  fabric_label: string;
  system_kg_before: number;
  actual_scale_kg: number;
  variance_kg: number;
  variance_pct: number;
  note: string;
}

export interface FabricCycleCountSession {
  id: number;
  title: string;
  note: string;
  total_items_counted: number;
  items_with_variance: number;
  total_shortage_kg: number;
  total_surplus_kg: number;
  created_by: string;
  created_at: string;
  items: FabricCycleCountItem[];
  anomalies_created_count?: number;
}

export interface FabricCycleCountCreatePayload {
  title?: string;
  note?: string;
  items: Array<{
    fabric_color_id: string | number;
    actual_scale_kg: number | string;
    note?: string;
  }>;
}

export interface AccessoryCycleCountItem {
  id: number;
  session_id: number;
  accessory_id: string;
  accessory_pk: number;
  accessory_label: string;
  unit: string;
  system_qty_before: number;
  actual_counted_qty: number;
  variance_qty: number;
  variance_pct: number;
  note: string;
}

export interface AccessoryCycleCountSession {
  id: number;
  title: string;
  note: string;
  total_items_counted: number;
  items_with_variance: number;
  total_shortage_qty: number;
  total_surplus_qty: number;
  created_by: string;
  created_at: string;
  items: AccessoryCycleCountItem[];
  anomalies_created_count?: number;
}

export interface AccessoryCycleCountCreatePayload {
  title?: string;
  note?: string;
  items: Array<{
    accessory_id: string | number;
    actual_counted_qty: number | string;
    note?: string;
  }>;
}

export interface ModelRequirement {
  id: string;
  model_id: string;
  color_id: string;
  part_name: string;
  planned_quantity: number;
  required_quantity?: number;
  /** صافي المصروف الفعلي من مخزن القماش لهذا اللون على الموديل (من دفتر FabricTransaction). */
  actual_issued_kg?: number;
  /** إجمالي المقصوص فعلياً في فرشات القص لهذا اللون على الموديل. */
  actual_cut_kg?: number;
  /** إجمالي ما تم تخصيصه لتفاصيل/ملحقات الموديل (شرايط/بييه/كول/أساور/جيوب). */
  trims_details_kg?: number;
  /** إجمالي ما تم إقفاله كهالك قص / بواقي. */
  cutting_waste_kg?: number;
  /** مجموع الإقفالات المغلقة (trims_details_kg + cutting_waste_kg). */
  closed_disposition_kg?: number;
  /** قائمة سجلات إقفال متبقي القص لهذا اللون على الموديل. */
  dispositions?: CuttingFabricDispositionItem[];
  /** الفائض الحقيقي القابل للإرجاع = max(0, actual_issued_kg - actual_cut_kg - closed_disposition_kg). */
  returnable_surplus_kg?: number;
  /** إجمالي الوزن المخطط في التصميم لهذا اللون عبر كل أجزاء الموديل. */
  color_planned_total_kg?: number;
  /** الفرق بين المخطط بالتصميم والمصروف الفعلي من المخزن (موجب = نقص خصم). */
  discrepancy_kg?: number;
  /** سعر الوحدة التاريخي — يُعاد null لمن لا يملك صلاحية عرض أسعار الخامات. */
  unit_price_snapshot?: number | null;
}

export interface ModelAccessory {
  id: string;
  model_id: string;
  target_type: 'shirt' | 'pants' | 'jacket' | 'single';
  piece_consumption: number;
  planned_quantity: number;
  accessory_id?: string;
  accessory_code?: string;
  accessory_name: string;
  unit?: string;
  image?: string;
  /** سعر الوحدة التاريخي — يُعاد null لمن لا يملك صلاحية عرض أسعار الإكسسوارات. */
  unit_price_snapshot?: number | null;
  /** حالة الصرف الفعلي من مخزن الإكسسوارات (يبقى محجوزاً حتى is_issued = true). */
  is_issued?: boolean;
  issued_quantity?: number;
  issued_to?: string;
  issued_at?: string;
  issued_by?: string;
  source_group_id?: string;
  source_group_name?: string;
}

export interface CuttingSpreadLayer {
  id?: string;
  spread_id?: string;
  color_name: string;
  colorName?: string;
  layers_count: number;
  layersCount?: number;
  layer_weight?: number;
  layerWeight?: number;
  pieces_count?: number;
  piecesCount?: number;
  shade_degree?: string;
  shadeDegree?: string;
  notes?: string;
}

export interface CuttingRecord {
  id: string;
  model_id: string;
  spread_number?: number;
  spreadNumber?: number;
  spreader_name?: string;
  spreaderName?: string;
  cutter_name?: string;
  cutterName?: string;
  color_name?: string;
  colorName?: string;
  color_layers?: CuttingSpreadLayer[];
  colorLayers?: CuttingSpreadLayer[];
  color_code?: string;
  fabric_name?: string;
  part?: 'shirt' | 'pants' | string;
  part_type?: GarmentPart | string;
  partType?: GarmentPart | string;
  routing_group_id?: number | null;
  routingGroupId?: number | null;
  routing_group_name?: string;
  routing_piece_id?: number | null;
  routingPieceId?: number | null;
  routing_piece_name?: string;
  is_sub_cut?: boolean;
  isSubCut?: boolean;
  sub_cut_label?: string;
  subCutLabel?: string;
  recorded_by?: string;
  layers_count: number;
  layersCount?: number;
  pieces_per_layer?: number;
  piecesPerLayer?: number;
  layer_weight: number;
  layerWeight?: number;
  pieces_count: number;
  piecesCount?: number;
  cut_pieces?: number;
  shade_degree?: string;
  shadeDegree?: string;
  notes?: string;
  created_at: string;
}

export type QCStageType = 'before_print' | 'after_print' | 'after_sewing';

// Unified garment part keys. 'shirt' is canonical for تيشرت (legacy code already uses it).
export type GarmentPart = 'shirt' | 'pants' | 'jacket' | 'single';

export const PART_LABELS: Record<GarmentPart, string> = {
  shirt: 'تيشرت',
  pants: 'بنطلون',
  jacket: 'جاكيت',
  single: 'قطعة واحدة'
};

export const PART_ORDER: GarmentPart[] = ['shirt', 'pants', 'jacket', 'single'];

export const getPartLabel = (part?: string): string =>
  PART_LABELS[(part as GarmentPart) || 'shirt'] || 'تيشرت';

// Model-level garment composition: which parts the model is made of.
// Drives which parts (تيشرت / بنطلون / جاكيت) appear in Design, Cutting and QC.
export type GarmentComposition = 'tshirt_only' | 'pants_only' | 'two_pieces' | 'three_pieces';

export const GARMENT_COMPOSITION_LABELS: Record<GarmentComposition, string> = {
  tshirt_only: 'تيشيرت فقط',
  pants_only: 'بنطلون فقط',
  two_pieces: 'قطعتان (تيشيرت + بنطلون)',
  three_pieces: 'ثلاث قطع (تيشيرت + بنطلون + جاكيت)'
};

export const GARMENT_COMPOSITION_ORDER: GarmentComposition[] = [
  'tshirt_only',
  'pants_only',
  'two_pieces',
  'three_pieces'
];

export const COMPOSITION_TO_PARTS: Record<GarmentComposition, GarmentPart[]> = {
  tshirt_only: ['shirt'],
  pants_only: ['pants'],
  two_pieces: ['shirt', 'pants'],
  three_pieces: ['shirt', 'pants', 'jacket']
};

export const DEFAULT_GARMENT_COMPOSITION: GarmentComposition = 'two_pieces';

export const partsForComposition = (composition?: string): GarmentPart[] =>
  COMPOSITION_TO_PARTS[(composition as GarmentComposition) || DEFAULT_GARMENT_COMPOSITION] ||
  COMPOSITION_TO_PARTS.two_pieces;

export interface QCMatrixCellInput {
  part_type?: GarmentPart;
  partType?: GarmentPart;
  color_name: string;
  size: string;
  good_qty: number;
  defect_qty: number;
  notes?: string;
}

export interface QCRecord {
  id: string;
  model_id: string;
  stage: QCStageType;
  part_type?: GarmentPart;
  partType?: GarmentPart;
  routing_piece_id?: number | null;
  routingPieceId?: number | null;
  routing_piece_name?: string;
  routing_group_id?: number | null;
  routingGroupId?: number | null;
  routing_group_name?: string;
  routing_step_index?: number | null;
  routingStepIndex?: number | null;
  cycle_number?: number;
  cycleNumber?: number;
  color_name?: string;
  size?: string;
  pieces_cut?: number;
  cut_pieces_ref?: number;
  good_qty: number;
  defect_qty: number;
  defect_notes?: string;
  counted_pieces?: number;
  defect_pieces?: number;
  notes?: string;
  created_at: string;
  timestamp?: string;
  inspector_name?: string;
}

/** سجل دفعة استلام واحدة (الاستلام الجزئي على دفعات). */
export interface ReceiveHistoryEntry {
  date: string;
  qty: number;
  total_received: number;
  user?: string;
  notes?: string;
}

export type DispatchStatus =
  | 'مرسل للمطبعة'
  | 'قيد التنفيذ'
  | 'استلام جزئي'
  | 'تم الاستلام بالمصنع';

export interface PrintDispatch {
  id: string;
  model_id: string;
  shop_name: string;
  /** معرف الورشة المسجلة المرتبطة (اختياري — يظل الاسم النصي هو المصدر الأساسي). */
  workshop_id?: string;
  piece_type?: GarmentPart;
  piece_label?: string; // "تيشرت" / "بنطلون" / "جاكيت"
  routing_piece_id?: number | null;
  routingPieceId?: number | null;
  routing_piece_name?: string;
  routing_group_id?: number | null;
  routingGroupId?: number | null;
  routing_group_name?: string;
  routing_step_index?: number | null;
  routingStepIndex?: number | null;
  cycle_number?: number;
  cycleNumber?: number;
  print_location?: string; // مكان الطباعة: صدر / ظهر / كم / تطريز
  print_details?: string; // تفاصيل الطباعة الحرة
  dispatched_at: string;
  expected_delivery_date?: string;
  pieces_count: number;
  /** إجمالي القطع المستلمة فعلياً (الاستلام الجزئي على دفعات). */
  received_pieces?: number;
  /** المتبقي في الورشة = pieces_count - received_pieces. */
  remaining_pieces?: number;
  /** سجل كل دفعة استلام. */
  receive_history?: ReceiveHistoryEntry[];
  print_type: string;
  cost_per_piece?: number | null;
  total_cost?: number | null;
  notes?: string;
  status: DispatchStatus;
  received_at?: string;
}

export type SewingDispatchStatus =
  | 'في ورشة المكن'
  | 'قيد الخياطة والتشغيل'
  | 'استلام جزئي'
  | 'تم الاستلام';

export interface SewingDispatch {
  id: string;
  model_id: string;
  workshop_name: string;
  /** معرف الورشة المسجلة المرتبطة (اختياري — يظل الاسم النصي هو المصدر الأساسي). */
  workshop_id?: string;
  pieces_count: number;
  /** إجمالي القطع المستلمة فعلياً (الاستلام الجزئي على دفعات). */
  received_pieces?: number;
  /** المتبقي في الورشة = pieces_count - received_pieces. */
  remaining_pieces?: number;
  /** سجل كل دفعة استلام. */
  receive_history?: ReceiveHistoryEntry[];
  dispatched_at: string;
  expected_delivery_date: string;
  status: SewingDispatchStatus;
  piece_type?: GarmentPart;
  piece_label?: string; // "تيشرت" / "بنطلون" / "جاكيت"
  routing_group_id?: number | null;
  routingGroupId?: number | null;
  routing_group_name?: string;
  routing_piece_id?: number | null;
  routingPieceId?: number | null;
  routing_piece_name?: string;
  received_at?: string;
  notes?: string;
  /** يُعاد null لمن لا يملك صلاحية عرض أسعار المكن. */
  cost_per_piece?: number | null;
  total_cost?: number | null;
}

/**
 * منطقة قص مؤقتة لصورة الموديل (إحداثيات بالبيكسل داخل الصورة الأصلية).
 * تُستخدم للمعاينة والطباعة فقط ولا تُحفظ في قاعدة البيانات ولا تُعدّل الصورة الأصلية.
 */
export interface ImageCropRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  natW: number;
  natH: number;
}

/* ------------------------------------------------------------------ */
/* Assembly & Packaging (الأسمبلي والأمبالاج)                         */
/* ------------------------------------------------------------------ */

export type PackagingStepKey =
  | 'sent_to_photo'
  | 'received_from_photo'
  | 'sent_to_print_cards'
  | 'received_printed_cards';

export const PACKAGING_STEP_ORDER: PackagingStepKey[] = [
  'sent_to_photo',
  'received_from_photo',
  'sent_to_print_cards',
  'received_printed_cards'
];

export const PACKAGING_STEP_LABELS: Record<PackagingStepKey, string> = {
  sent_to_photo: 'إرسال عينة للتصوير',
  received_from_photo: 'استلام الصور من المصور',
  sent_to_print_cards: 'إرسال الصور للمطبعة',
  received_printed_cards: 'استلام الورق المطبوع من المطبعة'
};

export interface PackagingRequirement {
  id: string;
  model_id: string;
  model_code?: string;
  sent_to_photo_date?: string | null;
  received_from_photo_date?: string | null;
  sent_to_print_cards_date?: string | null;
  received_printed_cards_date?: string | null;
  /** عدد قطع العينة المرسلة للتصوير (خصم مؤقت من الإنتاج). */
  photography_sent_qty?: number;
  /** عدد قطع العينة المستلمة من التصوير. */
  photography_received_qty?: number;
  /** القطع التي ما زالت في التصوير (مرسلة - مستلمة). */
  photography_outstanding_qty?: number;
  /** عجز في قطع العينة (يُحتسب بعد استلام الصور إن لم تُرجع كل القطع). */
  photography_shortage?: number;
  steps?: Record<PackagingStepKey, string | null>;
  missing_steps: string[];
  is_complete: boolean;
  notes?: string;
  updated_at?: string;
}

export type SecondaryReqStatus = 'not_started' | 'in_progress' | 'received';

export const SECONDARY_REQ_STATUS_LABELS: Record<SecondaryReqStatus, string> = {
  not_started: 'لم يبدأ',
  in_progress: 'قيد التنفيذ',
  received: 'تم الاستلام'
};

export interface ModelSecondaryRequirement {
  id: string;
  model_id: string;
  model_code: string;
  model_type?: string;
  model_status?: string;
  model_image?: string;
  // 1. التصوير
  photo_status: SecondaryReqStatus;
  photo_sent_qty: number;
  photo_studio_name: string;
  photo_sent_date?: string | null;
  photo_received_date?: string | null;
  photo_received_qty: number;
  photo_outstanding_qty?: number;
  photo_shortage?: number;
  photo_notes: string;
  // 2. ورق التصوير
  photo_paper_status: SecondaryReqStatus;
  photo_paper_printer_name: string;
  photo_paper_requested_qty: number;
  photo_paper_sent_date?: string | null;
  photo_paper_received_date?: string | null;
  photo_paper_received_qty: number;
  photo_paper_notes: string;
  // 3. الباركود
  barcode_status: SecondaryReqStatus;
  barcode_requested_qty: number;
  barcode_ordered_date?: string | null;
  barcode_received_date?: string | null;
  barcode_notes: string;
  // 3. الكروت (تجهيز ولصق الباركود — عمال)
  cards_status: SecondaryReqStatus;
  cards_printer_name: string;
  cards_employee_name?: string;
  cards_requested_qty: number;
  cards_ordered_date?: string | null;
  cards_received_date?: string | null;
  cards_received_qty: number;
  cards_notes: string;
  is_all_complete?: boolean;
  updated_at?: string;
  packagingRequirement?: PackagingRequirement | null;
}

export interface FinishingDefectsCell {
  repairs: number;
  scrap: number;
}

export interface FinishingDefectsMatrix {
  colors?: string[];
  sizes?: string[];
  cells?: Record<string, Record<string, FinishingDefectsCell>>;
  shortages?: Record<string, number>;
}

export interface FinishingRecord {
  id: string;
  model_id: string;
  model_code?: string;
  part_type: GarmentPart;
  piece_label?: string;
  routing_group_id?: number | null;
  routing_piece_id?: number | null;
  pieces_count?: number;
  daily_log_reminder_enabled?: boolean;
  logged_days_count?: number;
  total_logged_entries?: number;
  sewing_workshop_name?: string;
  vendor_name?: string;
  /** معرف الورشة المسجلة المرتبطة (اختياري — يظل الاسم النصي هو المصدر الأساسي). */
  workshop_id?: string;
  entry_date?: string | null;
  expected_exit_date?: string | null;
  actual_exit_date?: string | null;
  status: 'في التشطيب' | 'تم الاستلام';
  is_received: boolean;
  is_overdue?: boolean;
  notes?: string;
  /** مصفوفة جدول التصاليح والهوالك والعواجز لكل (لون × مقاس). */
  defects_matrix?: FinishingDefectsMatrix | null;
  total_repairs?: number;
  total_scrap?: number;
  total_shortages?: number;
  /** تُعاد null لمن لا يملك صلاحية عرض أسعار الأسمبلي/التشطيب. */
  cost_per_piece?: number | null;
  total_cost?: number | null;
  updated_at?: string;
}

export interface FinishingWorkerOption {
  id: number;
  employee_code: string;
  name: string;
  job_title: string;
  department: string;
  department_label: string;
}

export interface ColorSizeMatrix {
  colors: string[];
  sizes: string[];
  cells: Record<string, Record<string, number>>;
  color_totals: Record<string, number>;
  size_totals: Record<string, number>;
  batch_total: number;
}

export interface FinishingDailyLogEntry {
  id?: number;
  employee_id?: number | null;
  worker_name: string;
  color_name: string;
  size_name: string;
  quantity?: number;
  is_quantity_manual?: boolean;
  stage_task: string;
  notes: string;
  sort_order?: number;
}

export interface FinishingDailyLogsResponse {
  finishing_record_id?: string;
  assembly_record_id?: string;
  stage?: string;
  model_id: string;
  model_code: string;
  piece_label: string;
  entry_date: string;
  end_date: string;
  daily_log_reminder_enabled: boolean;
  available_dates: string[];
  days: Record<string, FinishingDailyLogEntry[]>;
  color_size_matrix?: ColorSizeMatrix;
}

export type AssemblyStageKey = 'ironing' | 'packaging' | 'dest';

export const ASSEMBLY_STAGE_ORDER: AssemblyStageKey[] = ['ironing', 'packaging', 'dest'];

export const ASSEMBLY_STAGE_LABELS: Record<AssemblyStageKey, string> = {
  ironing: 'قسم المكواة',
  packaging: 'قسم التعبئة والتغليف',
  dest: 'قسم الدَست'
};

// ---------------------------------------------------------------------------
// خامات التشغيل والأمبالاج (Packaging & Operating Materials MRP)
// فئات ديناميكية: يمكن إضافة أي فئة جديدة أو حذفها من الواجهة.
// الفئات الخمس التالية هي الافتراضية التي تُزرع تلقائياً كبيانات أولية فقط.
// ---------------------------------------------------------------------------
export type PackagingMaterialKey = string;

export const DEFAULT_PACKAGING_MATERIAL_KEYS: PackagingMaterialKey[] = [
  'bags',
  'cartons',
  'hangers',
  'newborn_bags',
  'dozen_bags'
];

/** الفئات الافتراضية (متوافق مع الكود القديم - استخدم packagingMaterialRules بدلاً منه). */
export const PACKAGING_MATERIAL_KEYS: PackagingMaterialKey[] = DEFAULT_PACKAGING_MATERIAL_KEYS;

export const PACKAGING_MATERIAL_LABELS: Record<string, string> = {
  bags: 'أكياس البلاستيك',
  cartons: 'الكرتون',
  hangers: 'الشماعات',
  newborn_bags: 'أكياس حديثي الولادة',
  dozen_bags: 'أكياس الدست'
};

export const PACKAGING_MATERIAL_EMOJI: Record<string, string> = {
  bags: '🛍️',
  cartons: '📦',
  hangers: '🧷',
  newborn_bags: '👶',
  dozen_bags: '🎁'
};

/** أيقونة افتراضية لأي فئة جديدة لا تملك أيقونة محددة. */
export const PACKAGING_MATERIAL_FALLBACK_ICON = '📦';

export type PackagingMaterialUnit = 'قطعة' | 'كيلو' | 'دستة' | 'متر';

export const PACKAGING_MATERIAL_UNITS: PackagingMaterialUnit[] = ['قطعة', 'كيلو', 'دستة', 'متر'];

export type PackagingMaterialRuleMode = 'fixed' | 'variable';

export const PACKAGING_MATERIAL_RULE_MODE_LABELS: Record<PackagingMaterialRuleMode, string> = {
  fixed: 'ثابتة لكل المقاسات',
  variable: 'متغيرة حسب المقاس'
};

export type PackagingMaterialOperation = 'add' | 'deduct' | 'adjust';

export const PACKAGING_MATERIAL_OPERATION_LABELS: Record<PackagingMaterialOperation, string> = {
  add: 'وارد جديد',
  deduct: 'منصرف',
  adjust: 'تعديل الرصيد'
};

export interface PackagingMaterialTransaction {
  id: string;
  size_rule_id: string;
  operation: PackagingMaterialOperation;
  operation_label?: string;
  amount: number;
  model_id?: string;
  model_code_ref?: string;
  notes?: string;
  timestamp?: string;
  created_at?: string;
  /** يُعاد null لمن لا يملك صلاحية عرض أسعار خامات التشغيل. */
  price_per_unit?: number | null;
  total_cost?: number | null;
}

export interface PackagingMaterialSizeRule {
  id: string;
  rule_id: string;
  rule_key?: PackagingMaterialKey;
  size_group_id: string;
  size_group_name: string;
  consumption_per_piece: number;
  dimensions_spec?: string;
  supplier_id?: string;
  supplier_name?: string;
  supplier_phone?: string;
  min_alert_threshold: number;
  current_stock: number;
  /** يُعاد null لمن لا يملك صلاحية عرض أسعار خامات التشغيل. */
  price_per_unit?: number | null;
  total_stock_value?: number | null;
  transactions?: PackagingMaterialTransaction[];
  updated_at?: string;
}

export interface PackagingMaterialRule {
  id: string;
  material_key: PackagingMaterialKey;
  name: string;
  /** أيقونة/إيموجي الفئة (اختياري للفئات القديمة). */
  icon?: string;
  unit: PackagingMaterialUnit;
  rule_mode: PackagingMaterialRuleMode;
  applicable_size_groups: string[];
  is_active: boolean;
  total_stock?: number;
  size_rules: PackagingMaterialSizeRule[];
  created_at?: string;
  updated_at?: string;
}

/** نتيجة حساب MRP لصف خامة/مقاس واحد. */
export interface PackagingMaterialDemand {
  sizeRuleId: string;
  totalPieces: number;
  modelCount: number;
  required: number;
  stock: number;
  shortage: number;
  consumptionPerPiece: number;
  belowMinThreshold: boolean;
  hasShortage: boolean;
}

// ---------------------------------------------------------------------------
// Independent per-part production stages.
// Each garment part (تيشرت / بنطلون / جاكيت) moves through these on its own;
// the model status is only a coarse label derived from the least advanced part.
// ---------------------------------------------------------------------------
export type PartStage =
  | 'cutting'
  | 'qc_before_print'
  | 'printing'
  | 'qc_after_print'
  | 'sewing'
  | 'qc_after_sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dest'
  | 'completed';

export const PART_STAGE_ORDER: PartStage[] = [
  'cutting',
  'qc_before_print',
  'printing',
  'qc_after_print',
  'sewing',
  'qc_after_sewing',
  'finishing',
  'ironing',
  'packaging',
  'dest',
  'completed'
];

export const PART_STAGE_LABELS: Record<PartStage, string> = {
  cutting: 'القص',
  qc_before_print: 'العد قبل الطباعة',
  printing: 'المطابع',
  qc_after_print: 'العد بعد الطباعة',
  sewing: 'المكن',
  qc_after_sewing: 'العد بعد المكن',
  finishing: 'التشطيب',
  ironing: 'المكواة',
  packaging: 'التعبئة والتغليف',
  dest: 'الدَست',
  completed: 'مخزن الإنتاج التام'
};

/** Stages at which a part counts as "arrived at packaging" for the lock rule. */
export const PACKAGING_READY_STAGES: PartStage[] = ['packaging', 'dest', 'completed'];

/** Visual badge per garment part (used on the independent part cards). */
export const PART_EMOJI: Record<GarmentPart, string> = {
  shirt: '👕',
  pants: '👖',
  jacket: '🧥',
  single: '🧵'
};

/** Coarse ModelStatus implied by each part stage (least advanced part wins). */
export const PART_STAGE_STATUS_MAP: Record<PartStage, ModelStatus> = {
  cutting: 'في القص',
  qc_before_print: 'العد قبل الطباعة',
  printing: 'جاهز للطباعة / التجميع',
  qc_after_print: 'العد بعد الطباعة',
  sewing: 'في قسم المكن',
  qc_after_sewing: 'العد بعد المكن',
  finishing: 'في التشطيب',
  ironing: 'في المكواة',
  packaging: 'في التعبئة والتغليف',
  dest: 'جاهز للدَست',
  completed: 'مخزن الإنتاج التام'
};

/** Legacy fallback: coarse status -> part stage (used when part_stages is empty). */
export const MODEL_STATUS_TO_PART_STAGE: Record<string, PartStage> = {
  'مرحلة التصميم': 'cutting',
  'تصميم': 'cutting',
  'في القص': 'cutting',
  'جاري القص': 'cutting',
  'العد قبل الطباعة': 'qc_before_print',
  'فرز قبل الطباعة': 'qc_before_print',
  'فرز وكنترول': 'qc_before_print',
  'جاهز للطباعة / التجميع': 'printing',
  'جاهز للمطبعة': 'printing',
  'مرسل للمطبعة': 'printing',
  'في المطبعة': 'printing',
  'العد بعد الطباعة': 'qc_after_print',
  'في قسم المكن': 'sewing',
  'العد بعد المكن': 'qc_after_sewing',
  'في التشطيب': 'finishing',
  'في المكواة': 'ironing',
  'في التعبئة والتغليف': 'packaging',
  'جاهز للدَست': 'dest',
  'مخزن الإنتاج التام': 'completed',
  'مكتمل الإنتاج': 'completed'
};

/** Derives the coarse model status from a {part: stage} map (slowest part wins). */
export const deriveStatusFromStages = (
  stages?: Partial<Record<GarmentPart, PartStage>>
): ModelStatus | undefined => {
  const values = (Object.values(stages || {}) as (PartStage | undefined)[]).filter(
    (stage): stage is PartStage => Boolean(stage)
  );
  if (!values.length) return undefined;
  const slowest = values.reduce((acc, stage) =>
    PART_STAGE_ORDER.indexOf(stage) < PART_STAGE_ORDER.indexOf(acc) ? stage : acc
  );
  return PART_STAGE_STATUS_MAP[slowest];
};

export interface PartStageInfo {
  stage: PartStage;
  stage_label?: string;
  ready_for_packaging?: boolean;
}

export interface PartStageItem {
  part: GarmentPart;
  label: string;
  stage: PartStage;
  stage_label?: string;
}

export interface PackagingReadiness {
  all_ready: boolean;
  has_arrived?: boolean;
  ready_parts: PartStageItem[];
  waiting_parts: PartStageItem[];
  parts?: Record<string, PartStageInfo>;
}

export interface PackagingMaterialDeductedItem {
  size_rule_id: string;
  material_name: string;
  size_group_name?: string;
  dimensions_spec?: string;
  unit: string;
  amount: number;
  old_stock?: number;
  new_stock?: number;
}

export interface PackagingMaterialShortageItem {
  size_rule_id: string;
  material_name: string;
  size_group_name?: string;
  dimensions_spec?: string;
  unit: string;
  required: number;
  available: number;
  shortage: number;
}

export interface PackagingExpectedPartInfo {
  key: string;
  label: string;
}

export interface PackagingExpectedCell {
  expected_sets: number;
  expected_leftovers: Record<string, number>;
  total_expected_leftover: number;
  part_net: Record<string, number>;
  part_gross: Record<string, number>;
  part_deductions: Record<string, { scrap: number; shortages: number }>;
}

export interface PackagingExpectedBreakdown {
  is_multi_part: boolean;
  parts: PackagingExpectedPartInfo[];
  colors: string[];
  sizes: string[];
  cells: Record<string, Record<string, PackagingExpectedCell>>;
  color_totals: Record<
    string,
    {
      expected_sets: number;
      expected_leftovers: Record<string, number>;
      total_expected_leftover: number;
    }
  >;
  size_totals: Record<
    string,
    {
      expected_sets: number;
      expected_leftovers: Record<string, number>;
      total_expected_leftover: number;
    }
  >;
  expected_leftovers_by_part: Record<string, number>;
  total_expected_sets: number;
  total_expected_leftovers: number;
  total_finishing_scrap: number;
  total_finishing_shortages: number;
}

export interface PackagingVarianceCell {
  packed_sets?: number;
  leftovers?: Record<string, number>;
  actual_leftover?: number;
  expected_sets?: number;
}

export interface PackagingVarianceMatrix {
  colors?: string[];
  sizes?: string[];
  parts?: PackagingExpectedPartInfo[];
  cells?: Record<string, Record<string, PackagingVarianceCell>>;
}

export interface PackagingVarianceResponse {
  assembly_record_id?: string | null;
  model_id: string;
  model_code: string;
  stage?: string;
  pieces_count?: number;
  expected_breakdown: PackagingExpectedBreakdown;
  packaging_variance_matrix: PackagingVarianceMatrix;
  total_packed_sets: number;
  total_actual_leftover: number;
  total_variance_diff: number;
  assemblyStageRecord?: AssemblyStageRecord;
}

export interface AssemblyStageRecord {
  id: string;
  model_id: string;
  model_code?: string;
  stage: AssemblyStageKey;
  stage_label?: string;
  part_type?: GarmentPart | string;
  piece_label?: string;
  part_label?: string;
  routing_group_id?: number | null;
  routing_piece_id?: number | null;
  pieces_count?: number;
  daily_log_reminder_enabled?: boolean;
  logged_days_count?: number;
  total_logged_entries?: number;
  previous_workshop_name?: string;
  vendor_name?: string;
  /** معرف الورشة المسجلة المرتبطة (اختياري — يظل الاسم النصي هو المصدر الأساسي). */
  workshop_id?: string;
  entry_date?: string | null;
  expected_exit_date?: string | null;
  actual_exit_date?: string | null;
  status: 'جارية الآن' | 'مكتملة';
  is_completed: boolean;
  is_overdue?: boolean;
  notes?: string;
  /** تُعاد null لمن لا يملك صلاحية عرض أسعار الأسمبلي. */
  cost_per_piece?: number | null;
  total_cost?: number | null;
  /** تم خصم خامات التعبئة والتغليف تلقائياً (يمنع الخصم المزدوج). */
  materials_deducted?: boolean;
  materials_deducted_details?: PackagingMaterialDeductedItem[];
  /** مرحلة الدَست: العدد الفعلي المتوقع مقابل المنفذ فعلياً والعجز المحسوب. */
  expected_pieces?: number;
  completed_pieces?: number | null;
  shortage_pieces?: number;
  /** مرحلة التعبئة والتغليف: مصفوفة فروق وبواقي التعبئة لكل (لون × مقاس) + الإجماليات المحسوبة. */
  packaging_variance_matrix?: PackagingVarianceMatrix | null;
  total_packed_sets?: number;
  total_actual_leftover?: number;
  total_variance_diff?: number;
  updated_at?: string;
}

export type WorkshopEvaluationStage = 'printing' | 'sewing' | 'finishing' | 'ironing' | 'packing';

export const WORKSHOP_EVALUATION_STAGE_LABELS: Record<WorkshopEvaluationStage, string> = {
  printing: 'مطابع وتطريز',
  sewing: 'مكن وخياطة',
  finishing: 'تشطيب',
  ironing: 'مكواة',
  packing: 'تعبئة وتغليف'
};

export interface WorkshopCriterionDef {
  key: string;
  label: string;
}

export const WORKSHOP_EVALUATION_CRITERIA: Record<WorkshopEvaluationStage, WorkshopCriterionDef[]> = {
  printing: [
    { key: 'print_quality', label: 'جودة الطباعة / التطريز' },
    { key: 'color_accuracy', label: 'ثبات ودقة الألوان' },
    { key: 'placement_accuracy', label: 'دقة التموضع والمقاس' },
    { key: 'delivery_timeliness', label: 'الالتزام بموعد التسليم' }
  ],
  sewing: [
    { key: 'sewing_quality', label: 'جودة الخياطة والتشطيب' },
    { key: 'delivery_timeliness', label: 'الالتزام بموعد التسليم' }
  ],
  finishing: [
    { key: 'finishing_quality', label: 'جودة التشطيب النهائي' },
    { key: 'delivery_timeliness', label: 'الالتزام بموعد التسليم' }
  ],
  ironing: [
    { key: 'work_quality', label: 'جودة الكي والفرد' },
    { key: 'finishing_quality', label: 'نظافة القطعة وسلامة القماش' },
    { key: 'delivery_timeliness', label: 'الالتزام بموعد التسليم' }
  ],
  packing: [
    { key: 'work_quality', label: 'جودة التطبيق والتعبئة' },
    { key: 'finishing_quality', label: 'دقة الكروت والليبل والتغليف' },
    { key: 'delivery_timeliness', label: 'الالتزام بموعد التسليم' }
  ]
};

export interface WorkshopEvaluation {
  id: string;
  workshop_id?: string;
  workshop_name: string;
  stage: WorkshopEvaluationStage;
  stage_label?: string;
  model_id: string;
  model_code?: string;
  print_dispatch_id?: string;
  sewing_dispatch_id?: string;
  finishing_record_id?: string;
  assembly_stage_record_id?: string;
  delivery_timeliness: number;
  work_quality: number;
  finishing_quality: number;
  criteria_scores?: Record<string, number>;
  criteria_items?: Array<{ key: string; label: string; score: number }>;
  overall_score: number;
  notes?: string;
  evaluated_by?: string;
  created_at?: string;
  updated_at?: string;
}

export interface WorkshopEvaluationRecentItem {
  id: string;
  model_code: string;
  stage?: WorkshopEvaluationStage;
  delivery_timeliness: number;
  work_quality: number;
  finishing_quality: number;
  criteria_scores?: Record<string, number>;
  overall_score: number;
  notes: string;
  evaluated_by: string;
  created_at: string;
}

export interface WorkshopEvaluationReportRow {
  workshop_id: string;
  workshop_name: string;
  phone: string;
  category: WorkshopEvaluationStage;
  category_label: string;
  evaluations_count: number;
  avg_delivery: number;
  avg_work_quality: number;
  avg_finishing_quality: number;
  criteria_averages?: Record<string, number>;
  overall_avg: number;
  total_dispatches: number;
  completed_dispatches: number;
  dispatched_pieces?: number;
  on_time_count: number;
  delayed_count?: number;
  timed_dispatches: number;
  on_time_percent: number | null;
  delay_percent?: number | null;
  shortage_pieces?: number;
  defect_pieces: number;
  total_checked_pieces: number;
  defect_percent: number;
  shortage_defect_percent?: number;
  /** الحقول التلقائية لتقييم الورش (الالتزام بالمواعيد + التصاليح والهالك من التشطيب). */
  auto_timeliness_score?: number | null;
  repairs_pieces?: number;
  scrap_pieces?: number;
  finishing_shortages_pieces?: number;
  finishing_delivered_pieces?: number;
  repairs_rate_pct?: number | null;
  repairs_score?: number | null;
  scrap_rate_pct?: number | null;
  scrap_score?: number | null;
  is_auto_rated?: boolean;
  recent_evaluations: WorkshopEvaluationRecentItem[];
}

export interface WorkshopEvaluationsReportResponse {
  category: string;
  search: string;
  sort?: string;
  date_from: string;
  date_to: string;
  criteria_definitions?: Record<string, WorkshopCriterionDef[]>;
  summary: {
    total_workshops: number;
    rated_workshops: number;
    total_evaluations: number;
    avg_overall: number;
    avg_on_time_percent: number;
    avg_delay_percent?: number;
    top_workshop: string;
    top_workshop_score: number;
    top_workshop_category_label?: string;
    worst_delayed_workshop?: string;
    worst_delayed_percent?: number;
    worst_delayed_count?: number;
    worst_delayed_category_label?: string;
  };
  workshops: WorkshopEvaluationReportRow[];
  generated_at: string;
}

export interface InternalMessage {
  id: string;
  sender_id: string;
  sender_name: string;
  receiver_id: string;
  receiver_name: string;
  content: string;
  created_at: string;
  is_read: boolean;
}

export type NotificationUrgency = 'tomorrow' | 'today' | 'overdue' | 'critical';
export type NotificationStage =
  | 'printing'
  | 'sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dest'
  | 'materials'
  | 'tasks'
  | 'material_anomaly'
  | 'accessories_readiness'
  | 'accounting_cheques';

export interface AppNotification {
  id: string;
  model_id: string;
  model_code: string;
  stage: NotificationStage;
  source_name: string;
  expected_date: string;
  urgency: NotificationUrgency;
  days_diff: number;
  title: string;
  message: string;
  is_read?: boolean;
  created_at: string;
  /** يميز تنبيهات خامات التشغيل وتنبيهات قائمة المهام ورقابة الخامات والشيكات عن تنبيهات مواعيد الاستلام. */
  kind?: 'delivery' | 'material' | 'task' | 'material_anomaly' | 'accessories_readiness' | 'daily_production_log' | 'cheque_due';
  /** رابط داخلي للانتقال إلى شاشة خامات التشغيل أو رقابة الخامات عند الضغط على التنبيه. */
  link_tab?: string;
  /** مفتاح الصلاحية المطلوبة لرؤية هذا التنبيه (بدونها لا يظهر للمستخدم). */
  permission_key?: string;
  /** قناة الإشعار التفصيلية (من أصل 14 قناة). */
  notification_channel?: import('../utils/notificationPermissionsCatalog').NotificationPermissionKey | '';
  /** موعد انتهاء تأجيل (إخفاء) التنبيه — يبقى مخفياً حتى هذا التوقيت. */
  snoozed_until?: string | null;
}

export type MaterialAnomalyType =
  | 'post_cutting_fabric_edit'
  | 'post_issue_accessory_edit'
  | 'routing_change_with_materials'
  | 'manual_stock_adjustment'
  | 'deleted_model_unrefunded';

export type MaterialAnomalySeverity = 'medium' | 'high' | 'critical';
export type MaterialAnomalyStatus = 'open' | 'ignored' | 'reverted' | 'corrected';

export interface MaterialAnomalyEventItem {
  id: number;
  anomaly_type: MaterialAnomalyType;
  anomaly_type_label: string;
  severity: MaterialAnomalySeverity;
  severity_label: string;
  status: MaterialAnomalyStatus;
  status_label: string;
  model_item_id: number | null;
  model_code_snapshot: string;
  model_name_snapshot: string;
  material_type: 'fabric' | 'accessory' | 'routing';
  material_id_snapshot: string;
  material_name_snapshot: string;
  before_payload: Record<string, any>;
  after_payload: Record<string, any>;
  stock_delta: number;
  actor_name: string;
  actor_user_id: number | null;
  occurred_at: string;
  resolved_by_name: string;
  resolved_at: string | null;
  resolution_note: string;
  corrected_value: number | null;
  is_revertible: boolean;
  is_correctable: boolean;
  // Rich forensic context
  actor_role_title?: string;
  source_method_code?: string;
  source_method_label?: string;
  source_screen_label?: string;
  is_linked_to_model?: boolean;
  linked_model_badge?: string;
  linked_model_ext_id?: string;
  linked_model_type?: string;
  linked_model_stage?: string;
  recorded_reason?: string;
  recorded_reason_display?: string;
  supplier_name?: string;
  estimated_financial_impact?: number | null;
  accessory_pk?: number | null;
  accessory_ext_id?: string;
  accessory_is_general_consumable?: boolean;
  can_promote_to_consumable?: boolean;
}

export interface MaterialAnomalyBulkApproveResponse {
  approved_count: number;
  approved_ids: number[];
  open_count: number;
  critical_count: number;
  resolved_count: number;
}

export interface MaterialAnomalyPromoteConsumableResponse {
  accessory_pk: number;
  accessory_ext_id: string;
  accessory_name: string;
  is_general_consumable: boolean;
  approved_count: number;
  approved_ids: number[];
  open_count: number;
  critical_count: number;
  resolved_count: number;
}

export interface MaterialAnomalyListResponse {
  results: MaterialAnomalyEventItem[];
  open_count: number;
  critical_count: number;
  resolved_count: number;
  can_resolve: boolean;
}

export interface FabricAuditDiscrepancyRow {
  model_id: string;
  model_pk: number;
  model_code: string;
  model_type: string;
  model_status: string;
  fabric_color_id: string;
  fabric_color_pk: number;
  fabric_name: string;
  color_code: string;
  color_name: string;
  hex_code: string;
  unit: string;
  fabric_remaining_kg: number;
  planned_kg: number;
  actual_issued_kg: number;
  actual_cut_kg: number;
  discrepancy_kg: number;
  design_vs_issued_diff_kg: number;
  cut_minus_issued_kg: number;
  cut_vs_issued_diff_kg: number;
  has_design_mismatch: boolean;
  has_cutting_mismatch: boolean;
  discrepancy_sources: ('design' | 'cutting')[];
  returnable_surplus_kg: number;
  can_sync_to_actual_cut: boolean;
  sync_to_planned_delta_kg: number;
  sync_to_actual_cut_delta_kg: number;
}

export interface FabricAuditResponse {
  rows: FabricAuditDiscrepancyRow[];
  summary: {
    affected_models_count: number;
    affected_rows_count: number;
    total_under_deducted_kg: number;
    total_over_deducted_kg: number;
    design_mismatch_rows_count?: number;
    cutting_mismatch_rows_count?: number;
    design_under_deducted_kg?: number;
    design_over_deducted_kg?: number;
    cutting_over_issued_kg?: number;
  };
  can_resolve: boolean;
}

export type FabricReconcileMode = 'sync_to_planned' | 'sync_to_actual_cut';

export interface FabricAuditBatchReconcileItemInput {
  model_id: string | number;
  fabric_color_id: string | number;
}

export interface FabricAuditBatchReconciledEntry {
  model_id: string;
  model_code: string;
  fabric_color_id: string;
  fabric_label: string;
  delta_kg: number;
  new_issued_kg: number;
}

export interface FabricAuditBatchSkippedEntry {
  model_id: string;
  model_code: string;
  fabric_color_id: string;
  fabric_label: string;
  reason: string;
}

export interface FabricAuditBatchReconcileResult {
  mode: FabricReconcileMode;
  reconciled_count: number;
  skipped_count: number;
  total_deducted_kg: string | number;
  total_refunded_kg: string | number;
  reconciled: FabricAuditBatchReconciledEntry[];
  skipped: FabricAuditBatchSkippedEntry[];
}

/** مدة تأجيل التنبيه بالساعات (Quick Snooze). */
export type SnoozeHours = 1 | 2 | 24 | 48;

export const SNOOZE_OPTIONS: { hours: SnoozeHours; label: string }[] = [
  { hours: 1, label: 'ساعة' },
  { hours: 2, label: 'ساعتين' },
  { hours: 24, label: 'يوم' },
  { hours: 48, label: 'يومين' }
];

/** مفتاح localStorage لحفظ التنبيهات المؤجلة. */
export const SNOOZED_NOTIFICATIONS_STORAGE_KEY = 'erp_snoozed_notifications';

export type AccessoryUnit = 'قطعة' | 'دستة' | 'متر' | 'باكو' | 'كيس' | 'كيلو' | 'بكرة';
export type AccessoryUsageType = 'stock' | 'custom_model' | 'carryover';

export interface AccessoryType {
  id: string;
  name: string;
  icon?: string;
  description?: string;
}

export interface AccessoryItem {
  id: string;
  type_id: string;
  type_name: string;
  code: string;
  name: string;
  image: string;
  image_thumb?: string;
  unit: AccessoryUnit;
  quantity: number;
  reserved_quantity: number;
  // يُعاد null لمن لا يملك صلاحية عرض أسعار الإكسسوارات.
  price_per_unit: number | null;
  supplier_id?: string;
  min_threshold: number;
  created_at?: string;

  // Advanced Usage & Deficit tracking
  usage_type: AccessoryUsageType;
  custom_model_code?: string;
  target_quantity?: number;
  delivered_quantity?: number;
  withdrawn_for_model?: boolean;
  /** صنف استهلاكي عام للمصنع (لا يشترط ربطه بموديل عند الصرف ولا يفتح بلاغ انحراف). */
  is_general_consumable?: boolean;
}

export interface AccessoryTransaction {
  id: string;
  accessory_id: string;
  accessory_code: string;
  accessory_name: string;
  operation: 'add' | 'deduct';
  amount: number;
  model_id?: string;
  model_code_ref?: string;
  notes?: string;
  timestamp: string;
  /** سعر الوحدة التاريخي وقت الحركة — يُعاد null لمن لا يملك صلاحية عرض أسعار الإكسسوارات. */
  unit_price_snapshot?: number | null;
  /** المورد المرتبط بالحركة (اختياري، للتوافق مع السجلات القديمة). */
  supplier_id?: string | null;
}

// ==========================================================================
// HR (الموارد البشرية)
// ==========================================================================

export type HRDepartmentKey =
  | 'design'
  | 'cutting'
  | 'fabric_warehouse'
  | 'accessories_warehouse'
  | 'sorting_control'
  | 'sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'administration'
  | 'crow'
  | 'accounting';

export interface HRDepartmentOption {
  key: HRDepartmentKey;
  label: string;
}

export const HR_DEPARTMENT_LABELS: Record<HRDepartmentKey, string> = {
  design: 'التصميم',
  cutting: 'القص',
  fabric_warehouse: 'مخزن القماش',
  accessories_warehouse: 'مخزن الإكسسوارات',
  sorting_control: 'الفرز والكنترول',
  sewing: 'المكن والخياطة',
  finishing: 'التشطيب',
  ironing: 'المكواة',
  packaging: 'التعبئة والتغليف',
  administration: 'الإداريين',
  crow: 'العمال (Crew)',
  accounting: 'المحاسبين (Accounting)'
};

export const HR_DEPARTMENTS: HRDepartmentOption[] = (
  Object.keys(HR_DEPARTMENT_LABELS) as HRDepartmentKey[]
).map((key) => ({ key, label: HR_DEPARTMENT_LABELS[key] }));

export type HRWeekDayKey =
  | 'Saturday'
  | 'Sunday'
  | 'Monday'
  | 'Tuesday'
  | 'Wednesday'
  | 'Thursday'
  | 'Friday';

export interface HRWeekDayOption {
  key: HRWeekDayKey;
  label: string;
}

export const HR_WEEK_DAYS: HRWeekDayOption[] = [
  { key: 'Saturday', label: 'السبت' },
  { key: 'Sunday', label: 'الأحد' },
  { key: 'Monday', label: 'الإثنين' },
  { key: 'Tuesday', label: 'الثلاثاء' },
  { key: 'Wednesday', label: 'الأربعاء' },
  { key: 'Thursday', label: 'الخميس' },
  { key: 'Friday', label: 'الجمعة' }
];

/** طريقة تطبيق قواعد التأخير/الخصم على الموظف. */
export type HRRuleApplicationMode = 'auto' | 'manual_review';

/** نوع المخالفة التي تعالجها القاعدة. */
export type HRRuleViolationType = 'late_arrival' | 'early_departure' | 'absence';

/** وحدة الخصم المترتب على المخالفة. */
export type HRRuleDeductionType = 'hours' | 'days';

/** طريقة تطبيق القاعدة: تلقائي أو مراجعة يدوية أولاً في الحضور والانصراف. */
export type HRRuleApplyMode = 'auto' | 'manual_review';

export interface HRAttendanceRule {
  id: string;
  violation_type: HRRuleViolationType;
  label?: string;
  from_minutes?: number;
  to_minutes?: number;
  until_time?: string;
  deduction_type: HRRuleDeductionType;
  deduction_value: number;
  apply_mode: HRRuleApplyMode;
  /** هل تُخصم هذه الشريحة من رصيد السماح الشهري (مع أثر رجعي عند التجاوز)؟ */
  uses_monthly_grace?: boolean;
}

/** نوع مكافأة العمل الإضافي: أيام أو ساعات. */
export type HROvertimeRewardType = 'hours' | 'days';

/** قاعدة/شريحة عمل إضافي مربوطة بوقت الانصراف أو بنهاية الوردية نسبياً. */
export interface HROvertimeRule {
  id: string;
  label?: string;
  from_time: string;
  to_time: string;
  offset_from_minutes?: number | null;
  offset_to_minutes?: number | null;
  reward_type: HROvertimeRewardType;
  reward_value: number;
}

export type HRBonusCategory = 'attendance' | 'quality' | 'other';
export type HRBonusValueType = 'fixed' | 'percent';

export interface HRBonusPlan {
  id: string;
  name: string;
  category: HRBonusCategory;
  category_label?: string;
  value_type: HRBonusValueType;
  value_type_label?: string;
  value: number;
  requires_full_month: boolean;
  affected_by_absence: boolean;
  absence_deduction_percent: number;
  affected_by_late: boolean;
  late_deduction_percent: number;
  is_active: boolean;
  notes?: string;
  employees_count?: number;
  created_at?: string;
}

export interface HRDirectBonus {
  id: string;
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  date: string;
  amount: number;
  reason?: string;
  created_at?: string;
}

export interface HRJobTitle {
  id: string;
  title: string;
  department: HRDepartmentKey;
  department_label?: string;
  employees_count?: number;
  created_at?: string;
}

export type HREmployeeMissingField = 'job' | 'biometric_code' | 'monthly_salary';

export interface HREmployeeBulkImportError {
  row: number;
  field?: string;
  message: string;
}

export interface HREmployeeBulkImportResult {
  created_count: number;
  updated_count: number;
  incomplete_count: number;
  skipped_rows: number;
  errors: HREmployeeBulkImportError[];
  employees: HREmployee[];
}

export interface HREmployee {
  id: string;
  employee_code: string;
  name: string;
  job_id: string;
  job_title?: string;
  department?: HRDepartmentKey;
  department_label?: string;
  // يُعاد null لمن لا يملك صلاحية الرواتب.
  monthly_salary: number | null;
  rule_application_mode: HRRuleApplicationMode;
  rule_application_mode_label?: string;
  national_id?: string;
  birth_date?: string | null;
  hire_date?: string | null;
  termination_date?: string | null;
  shift_start_time?: string;
  shift_end_time?: string;
  late_grace_minutes?: number | null;
  late_grace_period_months?: number | null;
  recurring_bonus_plan_ids?: string[];
  recurring_bonus_plans?: Array<{
    id: string;
    name: string;
    category: HRBonusCategory;
    category_label?: string;
    value_type: HRBonusValueType;
    value: number;
    is_active?: boolean;
  }>;
  phone?: string;
  photo?: string;
  notes?: string;
  is_active?: boolean;
  skip_incomplete_review?: boolean;
  missing_fields?: HREmployeeMissingField[];
  created_at?: string;
  updated_at?: string;
  /** الرتبة الهرمية للموظف. */
  rank_level?: number;
  rank_label?: string;
}

export interface HRAttendanceSettings {
  id?: string;
  official_start_time: string;
  official_end_time: string;
  weekly_off_day: HRWeekDayKey;
  weekly_off_day_label?: string;
  /** عدد أيام الشهر الحسابية ثابت دائماً = 30 يوماً. */
  month_calculation_days: number;
  /** معامل أجر العمل يوم الإجازة الأسبوعية (مثلاً 1.0 أو 1.5 أو 2.0). */
  weekly_off_work_multiplier?: number;
  /** معامل ساعات العمل الجزئي يوم الإجازة الأسبوعية. */
  weekly_off_partial_hour_multiplier?: number;
  /** معامل الإضافي في الأيام العادية. */
  overtime_regular_multiplier?: number;
  /** معامل الإضافي الليلي. */
  overtime_night_multiplier?: number;
  /** معامل العمل في الإجازات الرسمية. */
  overtime_holiday_multiplier?: number;
  /** رصيد السماح الافتراضي للتأخير (بالدقائق). */
  monthly_late_grace_minutes?: number;
  /** دورية رصيد السماح الافتراضية (بالشهور). */
  monthly_late_grace_period_months?: number;
  /** ساعات العمل اليومية المحسوبة ديناميكياً من مواعيد الحضور والانصراف. */
  working_hours_per_day?: number;
  rules_json: HRAttendanceRule[];
  overtime_rules: HROvertimeRule[];
  updated_at?: string;
}

export type HRAttendanceStatus = 'present' | 'absent' | 'leave' | 'missing_punch';

export type HRReviewStatus = 'auto_applied' | 'pending_review' | 'approved' | 'rejected';

export type HRAbsenceDecision = '' | 'unexcused' | 'excused_unpaid' | 'paid_company';

export type HRWeeklyOffOverride = 'default' | 'deduct_1' | 'deduct_2';

export interface HRAttendanceRecord {
  id: string;
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  department?: HRDepartmentKey;
  date: string;
  check_in?: string;
  check_out?: string;
  status: HRAttendanceStatus;
  status_label?: string;
  is_excused: boolean;
  absence_decision?: HRAbsenceDecision;
  absence_decision_label?: string;
  excuse_note?: string;
  manual_deduction?: boolean;
  calculated_deduction_days: number;
  calculated_deduction_hours: number;
  late_minutes?: number;
  early_minutes?: number;
  overtime_days?: number;
  overtime_hours?: number;
  weekly_off_worked_hours?: number | null;
  weekly_off_hour_multiplier_override?: number | null;
  sunday_deduction_days?: number;
  sunday_deduction_note?: string;
  weekly_off_override?: HRWeeklyOffOverride;
  weekly_off_override_label?: string;
  review_status: HRReviewStatus;
  review_status_label?: string;
  updated_at?: string;
}

export type HRPenaltyType = 'days' | 'hours';

/** إحصاءات أعلى شاشة سجل الحضور والانصراف (تُحسب على السيرفر). */
export interface HRAttendanceStats {
  month: string;
  month_start: string;
  month_end: string;
  workdays: number;
  total_employees: number;
  total_records: number;
  present: number;
  absent: number;
  leave: number;
  missing_punch: number;
  excused: number;
  pending_review: number;
  needs_decision?: number;
  late_records: number;
  compliance_percent: number;
  average_daily_absence: number;
  deduction_days: number;
  deduction_hours: number;
  approved_deduction_days?: number;
  approved_deduction_hours?: number;
  pending_deduction_days?: number;
  pending_deduction_hours?: number;
  worst_department: {
    department: string;
    label: string;
    total: number;
    absent: number;
    rate: number;
  } | null;
}

/** نتيجة رفع شيت البصمة واحتساب التأخير والغياب. */
export interface HRAttendanceImportResult {
  month: string;
  months?: string[];
  filename: string;
  imported: number;
  updated: number;
  processed: number;
  auto_absent?: number;
  skipped: number;
  total_rows: number;
  pending_review: number;
  unmatched_punches?: number;
  unmatched_codes?: string[];
  unmatched_codes_count?: number;
  total_pending_unmatched_codes?: number;
  error_count: number;
  errors: { row: number; message: string }[];
}

export interface HRUnmatchedPunchItem {
  id: number;
  work_date: string;
  check_in: string | null;
  check_out: string | null;
  month_key: string;
}

export interface HRUnmatchedCodeGroup {
  biometric_code: string;
  days_count: number;
  months: string[];
  dates: string[];
  first_date: string;
  last_date: string;
  punches: HRUnmatchedPunchItem[];
}

export interface HRUnmatchedCodesResponse {
  total_codes: number;
  total_punches: number;
  items: HRUnmatchedCodeGroup[];
}


export interface HRPenalty {
  id: string;
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  date: string;
  penalty_type: HRPenaltyType;
  penalty_type_label?: string;
  value: number;
  reason?: string;
  created_at?: string;
}

export type HRLoanKind = 'standard' | 'installment' | 'carryover_debt';

export interface HRLoan {
  id: string;
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  date: string;
  amount: number;
  loan_kind?: HRLoanKind;
  loan_kind_label?: string;
  parent_loan_id?: string | null;
  total_amount?: number;
  installments_count?: number;
  installment_number?: number;
  source_month?: string;
  notes?: string;
  created_at?: string;
}

// ---------------------------------------------------------------------------
// تقارير وتحليلات الموارد البشرية — شكل استجابة /api/hr-reports/
// ---------------------------------------------------------------------------
export interface HRReportLoanItem {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department: string;
  department_label: string;
  amount: number;
  notes: string;
}

export interface HRReportLoanDay {
  date: string;
  total: number;
  count: number;
  items: HRReportLoanItem[];
}

export interface HRReportLoansSummary {
  week_total: number;
  week_count: number;
  week_from: string;
  week_to: string;
  month_total: number;
  month_count: number;
  month_key: string;
  top_day: { date: string; total: number; count: number } | null;
}

export interface HRReportAnnualKpis {
  net_salary_total: number;
  loans_total: number;
  overtime_bonus_total: number;
  deductions_total: number;
  avg_monthly_labor_cost: number;
  active_workers: number;
}

export interface HRReportMonthRow {
  month: string;
  label: string;
  active_workers: number;
  earned_salary: number;
  overtime_bonus: number;
  loans: number;
  deductions: number;
  net_paid: number;
}

export interface HRReportDepartmentRow {
  department: string;
  label: string;
  workers: number;
  earned: number;
  overtime: number;
  loans: number;
  deductions: number;
  net: number;
  percent: number;
}

export interface HRReportComparisonRow {
  month: string;
  label: string;
  net: number;
  loans: number;
  deductions: number;
  overtime: number;
  net_change_pct: number | null;
}

export interface HRReportDisciplineEmployee {
  employee_id: string;
  employee_code: string;
  name: string;
  department: string;
  department_label: string;
  present_days: number;
  absent_days: number;
  late_minutes: number;
}

export interface HRReportDiscipline {
  most_committed: HRReportDisciplineEmployee[];
  most_absent: HRReportDisciplineEmployee[];
  worst_department: {
    department: string;
    label: string;
    absent_count: number;
    late_minutes: number;
  } | null;
}

export interface HRReportsPayload {
  available_years: number[];
  year: number;
  active_workers: number;
  range_from: string;
  range_to: string;
  loans_by_day: Record<string, HRReportLoanDay>;
  loans_summary: HRReportLoansSummary;
  annual: {
    kpis: HRReportAnnualKpis;
    months: HRReportMonthRow[];
    monthly_departments: Record<string, HRReportDepartmentRow[]>;
  };
  range: {
    from: string;
    to: string;
    comparison: HRReportComparisonRow[];
    department_breakdown: HRReportDepartmentRow[];
    discipline: HRReportDiscipline;
  };
}

/* ------------------------------------------------------------------ */
/* Reports & Statistics v2 — التقارير والإحصائيات                      */
/* ------------------------------------------------------------------ */

/** تارجت قسم: عدد القطع اليومي والشهري. */
export interface DepartmentTarget {
  daily: number;
  monthly: number;
}

export type DepartmentTargetsMap = Record<string, DepartmentTarget>;

/** صف فئة مقاس في تبويب "الموديلات حسب المقاس". */
export interface SizeCategoryReportRow {
  size_id: string;
  size_name: string;
  size_values: string;
  boys_models: number;
  girls_models: number;
  boys_pieces: number;
  girls_pieces: number;
  boys_value: number;
  girls_value: number;
  total_models: number;
  total_pieces: number;
}

export interface ReportBreakdownItem {
  key: string;
  label: string;
  models_count: number;
  pieces_count: number;
}

export interface ReportStageItem {
  key: string;
  label: string;
  models_count: number;
}

export type ReportMilestoneKey = 'design' | 'cut' | 'printed' | 'sewn' | 'dozens';

export interface ReportMilestoneItem {
  key: ReportMilestoneKey;
  label: string;
  completed_count: number;
  applicable_count: number;
  total_models: number;
  percent: number;
}

export interface ReportBrandOption {
  id: string;
  pk: number;
  name: string;
}

/** موديل خفيف داخل قائمة تفاصيل الموديلات المطابقة للفلاتر. */
export interface FilteredModelItem {
  model_id: number;
  client_id: string;
  model_code: string;
  model_type: string;
  gender: 'boys' | 'girls';
  image: string;
  brand_id?: string;
  brand_name?: string;
  size_id?: string;
  size_category: string;
  garment_composition: string;
  composition_label: string;
  status?: string;
  stage: string;
  stage_label: string;
  routing_mode?: string;
  cut_pieces: number;
}

export interface ModelsReportResponse {
  metric: 'models' | 'pieces';
  period?: 'all' | 'this_month' | '30d' | 'custom';
  date_from: string;
  date_to: string;
  brand_id?: string;
  brand_name?: string;
  brands?: ReportBrandOption[];
  composition_filter: string;
  model_type_filter: string;
  stage_filter: string;
  active_stage: string;
  active_milestone?: ReportMilestoneKey;
  milestones?: ReportMilestoneItem[];
  size_categories: SizeCategoryReportRow[];
  composition_breakdown: ReportBreakdownItem[];
  stage_breakdown: ReportStageItem[];
  model_types: string[];
  filtered_models: FilteredModelItem[];
  totals: {
    models: number;
    boys_models: number;
    girls_models: number;
    pieces: number;
    boys_pieces: number;
    girls_pieces: number;
    size_categories: number;
  };
  generated_at: string;
}

export type VelocityDepartmentKey = 'cutting' | 'printing' | 'sewing' | 'finishing' | 'dozens';
export type VelocityUnitKey = 'pieces' | 'sets' | 'models' | 'dozens';
export type VelocityPeriodKey = 'today' | '7d' | '30d' | 'this_month' | 'custom';
export type VelocityGranularityKey = 'daily' | 'weekly' | 'monthly';

export interface VelocitySeriesPoint {
  key: string;
  label: string;
  full_label: string;
  value: number;
  models_count: number;
}

export interface VelocityBreakdownRow {
  id: string;
  date: string;
  bucket_key: string;
  model_id: number;
  model_client_id: string;
  model_code: string;
  model_name: string;
  brand_name: string;
  workshop_or_actor: string;
  part_label: string;
  pieces: number;
  sets: number;
  dozens: number;
  display_value: number;
}

export interface VelocityMonitorAnalytics {
  department: VelocityDepartmentKey;
  department_label: string;
  unit: VelocityUnitKey;
  unit_label: string;
  unit_phrase: string;
  period: VelocityPeriodKey;
  period_label: string;
  granularity: VelocityGranularityKey;
  granularity_label: string;
  date_from: string;
  date_to: string;
  brand_id: string;
  brand_name: string;
  summary: {
    total: number;
    daily_average: number;
    peak: {
      bucket_key: string;
      date_label: string;
      short_label?: string;
      value: number;
    } | null;
    previous_period_total: number;
    delta_percent: number | null;
    distinct_models: number;
    operations_count: number;
  };
  series: VelocitySeriesPoint[];
  breakdown: VelocityBreakdownRow[];
  generated_at: string;
}

export interface PinnedVelocityMonitor {
  id: number;
  title: string;
  raw_title: string;
  department: VelocityDepartmentKey;
  department_label: string;
  unit: VelocityUnitKey;
  unit_label: string;
  unit_phrase: string;
  period: VelocityPeriodKey;
  period_label: string;
  granularity: VelocityGranularityKey;
  granularity_label: string;
  brand_id: string;
  brand_name: string;
  custom_date_from: string;
  custom_date_to: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  analytics?: VelocityMonitorAnalytics;
}

/* ------------------------------------------------------------------ */
/* Production & Speed Analytics Studio (Prompt 4 — All 7 Departments)  */
/* ------------------------------------------------------------------ */

export type ProductionSpeedDepartmentKey =
  | 'cutting'
  | 'printing'
  | 'sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dozens';

export type ProductionSpeedUnitKey = 'piece' | 'set' | 'model' | 'dozen';
export type ProductionSpeedPeriodKey = 'today' | '7d' | '14d' | '30d' | '90d' | 'this_month' | 'custom';
export type ProductionSpeedGranularityKey = 'daily' | 'weekly' | 'monthly';
export type ProductionSpeedChartMode = 'grouped' | 'stacked' | 'line';

export interface SavedProductionSpeedMonitor {
  id: string;
  name: string;
  department: ProductionSpeedDepartmentKey;
  unit: ProductionSpeedUnitKey;
  period: ProductionSpeedPeriodKey;
  granularity: ProductionSpeedGranularityKey;
  brand: string;
  workers: string[];
  stage_tasks: string[];
  custom_date_from?: string;
  custom_date_to?: string;
}

export interface ProductionSpeedWorkerOption {
  key: string;
  name: string;
  employee_code?: string;
  department: ProductionSpeedDepartmentKey;
  department_label: string;
  role_hint?: string;
  logged_entries_count: number;
}

export interface ProductionSpeedBucket {
  key: string;
  label: string;
  short_label: string;
  start_date: string;
  end_date: string;
  total: number;
  by_department: Record<string, number>;
  by_worker: Record<string, number>;
}

export interface ProductionSpeedKPIs {
  total: number;
  daily_average: number;
  peak_value: number;
  peak_label: string;
  previous_period_total: number;
  change_pct: number | null;
  distinct_models_count: number;
  operations_count: number;
}

export interface ProductionSpeedDepartmentSummary {
  department: ProductionSpeedDepartmentKey;
  department_label: string;
  total: number;
  daily_average: number;
  peak_value: number;
  peak_label: string;
  distinct_models_count: number;
  operations_count: number;
  share_pct: number;
}

export interface ProductionSpeedWorkerLeaderboardRow {
  rank: number;
  key: string;
  name: string;
  employee_code?: string;
  role_hint?: string;
  department: ProductionSpeedDepartmentKey;
  department_label: string;
  total: number;
  daily_average: number;
  active_days: number;
  peak_value: number;
  peak_date: string;
  models_count: number;
  operations_count: number;
  share_pct: number;
}

export interface ProductionSpeedDrilldownRow {
  id: string;
  date: string;
  bucket_key: string;
  department: ProductionSpeedDepartmentKey;
  department_label: string;
  model_id: number;
  model_client_id: string;
  model_code: string;
  model_type: string;
  brand: string;
  piece_label: string;
  worker_key?: string;
  worker_name?: string;
  color_name?: string;
  size_name?: string;
  stage_task?: string;
  value: number;
  raw_pieces: number;
  sets: number;
  dozens: number;
  notes?: string;
}

export interface ProductionSpeedResponse {
  departments: ProductionSpeedDepartmentKey[];
  department_labels: Record<string, string>;
  unit: ProductionSpeedUnitKey;
  unit_label: string;
  unit_phrase: string;
  period: ProductionSpeedPeriodKey;
  granularity: ProductionSpeedGranularityKey;
  date_from: string;
  date_to: string;
  brand: string;
  available_workers: ProductionSpeedWorkerOption[];
  available_stage_tasks: string[];
  available_brands: string[];
  buckets: ProductionSpeedBucket[];
  kpis: ProductionSpeedKPIs;
  department_summaries: ProductionSpeedDepartmentSummary[];
  worker_leaderboard: ProductionSpeedWorkerLeaderboardRow[];
  drilldown_rows: ProductionSpeedDrilldownRow[];
  drilldown_truncated?: boolean;
  generated_at: string;
}

/** نقطة يومية في سلسلة قسم (تبويب الإنتاج والسرعة). */
export interface DepartmentDailyPoint {
  date: string;
  label: string;
  pieces: number;
  target: number;
}

export interface DepartmentReportCard {
  key: string;
  label: string;
  icon: string;
  color: string;
  models_count: number;
  pieces_count: number;
  avg_daily: number;
  target: number;
  target_daily: number;
  target_monthly: number;
  progress_percent: number;
  previous_pieces: number;
  delta: number;
  delta_percent: number;
  daily_series: DepartmentDailyPoint[];
}

export interface ProductionDepartmentsResponse {
  period: string;
  period_label: string;
  date_from: string;
  date_to: string;
  days: number;
  departments: DepartmentReportCard[];
  targets: DepartmentTargetsMap;
  generated_at: string;
}

/** مفاتيح مراحل الفقد الأربع التي يفصّلها تقرير العجز. */
export type StageLossKey = 'cutting' | 'printing' | 'embroidery' | 'sewing';

/** مقدار الفقد لكل مرحلة (بالقطع). */
export type StageLosses = Record<StageLossKey, number>;

/** إجمالي الفقد في مرحلة واحدة على مستوى كل الموديلات المعروضة. */
export interface StageLossTotal {
  key: StageLossKey;
  label: string;
  loss: number;
  models_count: number;
}

/** صف موديل في تبويب "المشاكل والعجز". */
export interface ShortageReportRow {
  model_id: number;
  client_id: string;
  model_code: string;
  model_type: string;
  image: string;
  status: string;
  stage: string;
  stage_label: string;
  garment_composition: string;
  composition_label: string;
  cut_pieces: number;
  current_pieces: number;
  shortage: number;
  shortage_percent: number;
  /** فقد هذا الموديل موزّعاً على مراحل الإنتاج (مجموع القطع). */
  stage_losses: StageLosses;
}

export interface DefectStageRow {
  stage: string;
  label: string;
  defects: number;
  counted: number;
}

export interface QualityShortageResponse {
  summary: {
    models_count: number;
    total_cut_pieces: number;
    total_current_pieces: number;
    total_shortage: number;
    total_shortage_percent: number;
    total_defects: number;
    worst_stage: DefectStageRow;
    /** إجمالي الفقد لكل مرحلة على مستوى الموديلات المعروضة. */
    loss_by_stage?: StageLosses;
  };
  defects_by_stage: DefectStageRow[];
  /** إجمالي الفقد موزّعاً على مراحل الإنتاج (مرتّب تنازلياً). */
  stage_loss_totals?: StageLossTotal[];
  models: ShortageReportRow[];
  sort: string;
  search: string;
  generated_at: string;
}

/** مرحلة داخل تفصيل الموديل (Waterfall): مدخل → مخرج → فقد. */
export interface ModelWaterfallStage {
  key: string;
  label: string;
  in_qty: number;
  out_qty: number;
  loss: number;
}

export interface ModelWaterfallPart {
  part: string;
  label: string;
  cut_pieces: number;
  good_pieces: number;
  printed_pieces: number;
  sewn_pieces: number;
  shortage: number;
  /** أرقام العد لكل مرحلة لهذه القطعة (سليم/تالف). */
  qc_before_print: number;
  before_print_defect: number;
  qc_after_print: number;
  after_print_defect: number;
  qc_after_sewing: number;
  after_sewing_defect: number;
  /** أرقام المطابع (بدون التطريز). */
  print_sent: number;
  print_received: number;
  print_loss: number;
  /** أرقام التطريز. */
  embroidery_sent: number;
  embroidery_received: number;
  embroidery_loss: number;
  /** أرقام المكن. */
  sewing_sent: number;
  sewing_received: number;
  sewing_loss: number;
  /** فقد هذه القطعة موزّعاً على المراحل الأربع. */
  loss_by_stage: StageLosses;
  stages: ModelWaterfallStage[];
}

export interface ModelAssemblyStage {
  key: string;
  label: string;
  in_qty: number;
  out_qty: number;
  loss: number;
  status: 'completed' | 'in_progress' | 'not_started';
  status_label: string;
  records_count: number;
  completed_count: number;
}

export interface ModelStageWaterfallResponse {
  model: {
    id: number;
    model_code: string;
    model_type: string;
    image: string;
    status: string;
    stage: string;
    stage_label: string;
    garment_composition: string;
    composition_label: string;
    target_cut_quantity: number;
    total_cut_pieces: number;
    count_after_sewing: number;
    dest_expected_pieces?: number;
    dest_completed_pieces?: number | null;
    dest_shortage_pieces?: number;
  };
  parts: ModelWaterfallPart[];
  model_stages: ModelAssemblyStage[];
  summary: {
    cut_total: number;
    good_total: number;
    shortage_total: number;
    shortage_percent: number;
    /** إجمالي الفقد لكل مرحلة (مجموع القطع). */
    loss_by_stage: StageLosses;
    dest_shortage?: number;
  };
  generated_at: string;
}

export interface DepartmentTargetsResponse {
  targets: DepartmentTargetsMap;
  can_edit: boolean;
}

export type PurchaseRequestCategory = 'إكسسوارات' | 'قماش' | 'خامات تغليف' | 'أخرى';
export type PurchaseRequestStatus = 'pending' | 'purchased';

export const PURCHASE_REQUEST_CATEGORIES: PurchaseRequestCategory[] = [
  'إكسسوارات',
  'قماش',
  'خامات تغليف',
  'أخرى'
];

export interface PurchaseRequest {
  id: string;
  item_name: string;
  image?: string;
  quantity: number;
  unit: string;
  model_id?: string;
  model_code?: string;
  model_code_text?: string;
  category: PurchaseRequestCategory | string;
  notes?: string;
  status: PurchaseRequestStatus;
  purchased_price?: number | null;
  supplier_id?: string;
  supplier_name?: string;
  purchase_notes?: string;
  purchased_at?: string;
  purchased_at_iso?: string;
  purchased_by?: string;
  created_by?: string;
  created_at?: string;
  created_at_iso?: string;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// Phase 1: Factories / Brands, Dozens Packing, and Finished Goods Warehouse
// ---------------------------------------------------------------------------

export interface FactoryBrand {
  id: string;
  db_id?: number;
  name: string;
  subtitle?: string;
  phone?: string;
  address?: string;
  invoice_note?: string;
  logo_url: string;
  logo_thumb_url?: string;
  is_active: boolean;
  created_at?: string;
}

export interface AfterSewingMatrixPart {
  part_type: string;
  part_label: string;
  colors: string[];
  sizes: string[];
  cells: Record<string, Record<string, number>>;
  row_totals: Record<string, number>;
  col_totals: Record<string, number>;
  grand_total: number;
}

export interface AfterSewingMatrix {
  size_category_name: string;
  sizes: string[];
  colors: string[];
  cells: Record<string, Record<string, number>>;
  row_totals: Record<string, number>;
  col_totals: Record<string, number>;
  grand_total: number;
  by_part?: AfterSewingMatrixPart[];
}

export interface DozenReadyModel {
  id: string;
  model_id: string;
  model_code: string;
  model_type: string;
  model_description: string;
  model_image: string;
  model_image_thumb?: string;
  model_status: string;
  size_category_id: string;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  actual_pieces: number;
  expected_dozens: number;
  expected_remainder_pieces: number;
  created_at?: string;
  after_sewing_matrix?: AfterSewingMatrix;
}

export interface DozenProductionLogItem {
  id: string;
  db_id?: number;
  run_id: string;
  dozens_count: number;
  extra_pieces: number;
  total_pieces: number;
  recorded_by_id?: string;
  recorded_by_name: string;
  recorded_at: string;
  recorded_at_display: string;
  notes: string;
}

export interface DozenProductionRunItem {
  id: string;
  db_id?: number;
  model_id: string;
  model_code: string;
  model_type: string;
  model_description: string;
  model_image: string;
  model_image_thumb?: string;
  model_status: string;
  size_category_id: string;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  started_at: string;
  started_at_display: string;
  started_by_id?: string;
  started_by_name: string;
  actual_pieces: number;
  expected_dozens: number;
  expected_remainder_pieces: number;
  completed_pieces: number;
  completed_dozens: number;
  completed_remainder_pieces: number;
  remaining_pieces: number;
  remaining_dozens: number;
  remaining_remainder_pieces: number;
  is_temporarily_shelved: boolean;
  shelved_at?: string | null;
  shelved_note: string;
  completed_at?: string | null;
  completed_at_display?: string;
  logs: DozenProductionLogItem[];
  after_sewing_matrix?: AfterSewingMatrix;
}

export interface DozensDashboardResponse {
  ready: DozenReadyModel[];
  in_progress: DozenProductionRunItem[];
  shelved: DozenProductionRunItem[];
  completed: DozenProductionRunItem[];
  summary: {
    ready_count: number;
    in_progress_count: number;
    shelved_count: number;
    completed_count: number;
  };
}

export interface FinishedGoodsStockItem {
  id: string;
  db_id?: number;
  model_id: string;
  model_code: string;
  model_type: string;
  model_image: string;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  description: string;
  total_received_pieces: number;
  total_sold_pieces: number;
  available_pieces: number;
  available_dozens: number;
  available_remainder_pieces: number;
  unit_price: number | null;
  total_value: number | null;
  can_view_prices: boolean;
  can_manage_prices: boolean;
  farsha_number: string;
  farsha_assigned_at?: string | null;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// Phase 2: Accounting Section (Seasons, Customers & Invoices)
// ---------------------------------------------------------------------------

export type AccountingSeasonStatus = 'open' | 'closed';

export interface AccountingSeason {
  id: string;
  db_id?: number;
  name: string;
  start_date: string;
  end_date: string;
  status: AccountingSeasonStatus;
  status_label: string;
  is_current: boolean;
  closed_at?: string | null;
  closed_at_display?: string;
  closed_by_id?: string;
  closed_by_name?: string;
  notes: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
  active_customers_count: number;
  invoices_count: number;
  returns_count: number;
  payments_count: number;
  adjustments_count?: number;
  total_opening_balance: number;
  total_invoices: number;
  total_returns: number;
  total_payments: number;
  total_adjustments?: number;
  net_balances: number;
}

export interface SeasonClosingPreviewCustomer {
  customer_id: string;
  customer_db_id?: number;
  customer_name: string;
  customer_phone: string;
  opening_balance: number;
  total_invoices: number;
  total_returns: number;
  total_payments: number;
  total_adjustments?: number;
  closing_balance: number;
  balance_status: 'debit' | 'credit' | 'settled';
  balance_status_label: string;
  invoices_count: number;
  returns_count: number;
  payments_count: number;
  adjustments_count?: number;
}

export interface SeasonClosingPreviewSummary {
  total_customers: number;
  non_zero_customers: number;
  debit_customers_count: number;
  credit_customers_count: number;
  settled_customers_count: number;
  total_opening_balance: number;
  total_invoices: number;
  total_returns: number;
  total_payments: number;
  total_adjustments?: number;
  total_debit_balances: number;
  total_credit_balances: number;
  net_closing_balance: number;
}

export interface SeasonClosingPreview {
  season: AccountingSeason;
  open_target_seasons: AccountingSeason[];
  customers: SeasonClosingPreviewCustomer[];
  summary: SeasonClosingPreviewSummary;
}

export interface SeasonCloseResult {
  closed_season: AccountingSeason;
  next_season: AccountingSeason;
  summary: {
    carried_customers_count: number;
    settled_customers_count: number;
    settled_payments_count: number;
    carried_debit_total: number;
    carried_credit_total: number;
    carried_net_balance: number;
    settled_net_balance: number;
  };
}

export interface AccountingCustomer {
  id: string;
  db_id?: number;
  name: string;
  discount_percentage: number;
  phone: string;
  address: string;
  is_active: boolean;
  season_id?: string | null;
  season_name?: string;
  opening_balance?: number;
  invoices_count: number;
  total_invoiced_amount: number;
  total_sales: number;
  total_returns: number;
  total_payments: number;
  total_adjustments?: number;
  current_balance: number;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  updated_at?: string;
}

export type CustomerPaymentMethod = 'cash' | 'bank_transfer' | 'cheque' | 'other';

export type ChequeStatus =
  | 'in_portfolio'
  | 'deposited'
  | 'collected'
  | 'endorsed'
  | 'bounced'
  | 'cancelled';

export type ChequeManualCollectionStatus =
  | 'pending'
  | 'collected_manually'
  | 'written_off';

export interface AccountingCheque {
  id: string;
  db_id?: number;
  season_id?: string | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  drawer_name: string;
  drawer_name_normalized: string;
  cheque_number: string;
  bank_name: string;
  amount: number;
  received_date: string;
  due_date: string;
  days_until_due: number | null;
  is_overdue: boolean;
  is_due_soon: boolean;
  image_url: string;
  image_thumb_url?: string;
  received_from_customer_id: string;
  received_from_customer_name: string;
  linked_payment_id?: string | null;
  linked_payment_number?: number | null;
  linked_payment_status?: string;
  status: ChequeStatus;
  status_label: string;
  endorsed_to_name: string;
  endorsed_date: string;
  endorsed_notes: string;
  bounced_date: string;
  bounce_reason: string;
  manual_collection_status: ChequeManualCollectionStatus;
  manual_collection_status_label: string;
  manual_collected_amount: number;
  manual_remaining_amount: number;
  manual_collected_date: string;
  manual_collection_notes: string;
  notes: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
  updated_at?: string;
}

export interface ChequeManualWarningRecord {
  id: string;
  db_id?: number;
  drawer_name: string;
  drawer_name_normalized: string;
  risk_note: string;
  is_active: boolean;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
}

export interface ChequeDrawerCheckResult {
  drawer_name: string;
  drawer_name_normalized: string;
  bounced_count: number;
  bounced_total_amount: number;
  last_bounced_date: string;
  manual_warning: ChequeManualWarningRecord | null;
  has_warning: boolean;
  is_high_risk: boolean;
}

export interface BadChequeDrawerItem {
  drawer_name: string;
  drawer_name_normalized: string;
  bounced_count: number;
  bounced_total_amount: number;
  last_bounced_date: string;
  is_manual: boolean;
  manual_id: string | null;
  risk_note: string;
  manual_created_at: string;
  manual_created_by_name: string;
  has_warning: boolean;
  is_high_risk: boolean;
}

export interface ChequeAlertSettingsResponse {
  cheque_alert_days_before: number;
  due_soon_count: number;
  overdue_count: number;
  due_soon_total_amount: number;
  cheques: AccountingCheque[];
}

export interface AccountingCustomerPayment {
  id: string;
  db_id?: number;
  payment_number: number;
  season_id?: string | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  collection_batch_id?: string | null;
  collection_batch_number?: number | null;
  collection_batch_collector_name?: string;
  customer_id: string;
  customer_name: string;
  payment_date: string;
  amount: number;
  payment_method: CustomerPaymentMethod;
  payment_method_label: string;
  reference_number: string;
  cheque_due_date: string;
  cheque_id?: string | null;
  cheque_number?: string;
  cheque_drawer_name?: string;
  cheque_bank_name?: string;
  cheque_status?: ChequeStatus | '';
  cheque_status_label?: string;
  notes: string;
  status: 'active' | 'cancelled';
  status_label: string;
  cancelled_at?: string | null;
  cancelled_at_display?: string;
  cancelled_by_id?: string;
  cancelled_by_name?: string;
  cancel_reason: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
}

export interface AccountingPaymentCustomerOption {
  id: string;
  db_id?: number;
  name: string;
  phone: string;
  discount_percentage: number;
  current_balance: number;
}

export interface PaymentBatchMethodTotals {
  cash: number;
  bank_transfer: number;
  cheque: number;
  other: number;
}

export interface AccountingPaymentCollectionBatch {
  id: string;
  db_id?: number;
  batch_number: number;
  season_id?: string | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  collection_date: string;
  collector_name: string;
  notes: string;
  total_amount: number;
  total_count: number;
  active_total_amount: number;
  active_count: number;
  cancelled_count: number;
  cash_total: number;
  bank_transfer_total: number;
  cheque_total: number;
  other_total: number;
  method_totals: PaymentBatchMethodTotals;
  method_counts: PaymentBatchMethodTotals;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
  payments: AccountingCustomerPayment[];
}

export interface BatchPaymentEntryPayload {
  customer_id: string;
  amount: number;
  payment_method: CustomerPaymentMethod;
  reference_number?: string;
  notes?: string;
  drawer_name?: string;
  cheque_number?: string;
  bank_name?: string;
  due_date?: string;
}

export interface CreatePaymentBatchPayload {
  collection_date?: string;
  collector_name?: string;
  notes?: string;
  season_id?: string;
  entries: BatchPaymentEntryPayload[];
}

export type CustomerAdjustmentType =
  | 'retroactive_discount'
  | 'clearance_break'
  | 'eid_bonus'
  | 'other_credit';

export interface CustomerAdjustmentBreakdownItem {
  model_id: string;
  model_code: string;
  description: string;
  quantity_pieces: number;
  unit_price: number;
  original_discount_pct: number;
  applied_discount_pct: number;
  line_discount_amount: number;
}

export interface CustomerAdjustmentRelatedInvoice {
  id: string;
  db_id?: number;
  invoice_number: number;
  invoice_date: string;
  subtotal: number;
  returned_subtotal?: number;
  eligible_subtotal?: number;
  discount_percentage: number;
  discount_amount: number;
  prior_retroactive_discount?: number;
  total_amount: number;
  status: string;
}

export interface AccountingCustomerAdjustment {
  id: string;
  db_id?: number;
  adjustment_number: number;
  season_id?: string | null;
  season_db_id?: number | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  customer_id: string;
  customer_db_id?: number | null;
  customer_name: string;
  customer_phone?: string;
  adjustment_type: CustomerAdjustmentType;
  adjustment_type_label: string;
  adjustment_date: string;
  amount: number;
  old_discount_percentage?: number | null;
  new_discount_percentage?: number | null;
  base_amount: number;
  related_invoices: CustomerAdjustmentRelatedInvoice[];
  related_invoice_ids: string[];
  related_invoice_numbers: number[];
  items_breakdown: CustomerAdjustmentBreakdownItem[];
  status: 'active' | 'cancelled';
  status_label: string;
  cancelled_at?: string | null;
  cancelled_at_display?: string;
  cancelled_by_id?: string;
  cancelled_by_name?: string;
  cancel_reason: string;
  notes: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
}

export interface AccountingAdjustmentCustomerOption {
  id: string;
  db_id?: number;
  name: string;
  phone: string;
  discount_percentage: number;
  invoices_count: number;
  total_sales: number;
  total_adjustments: number;
  current_balance: number;
}

export interface SimulateDiscountComparisonRow {
  test_percentage: number;
  base_subtotal: number;
  current_discount_amount: number;
  prior_retroactive_discount?: number;
  gross_subtotal?: number;
  total_returns_subtotal?: number;
  net_eligible_subtotal?: number;
  proposed_discount_amount: number;
  discount_difference: number;
  current_net_total: number;
  proposed_net_total: number;
  current_balance: number;
  projected_balance: number;
}

export interface SimulateDiscountInvoiceItem {
  model_id: string;
  model_code: string;
  description: string;
  quantity_pieces: number;
  unit_price: number;
  line_total: number;
}

export interface SimulateDiscountInvoice {
  id: string;
  db_id?: number;
  invoice_number: number;
  invoice_date: string;
  subtotal: number;
  returned_subtotal?: number;
  eligible_subtotal?: number;
  discount_percentage: number;
  discount_amount: number;
  prior_retroactive_discount?: number;
  total_amount: number;
  total_pieces_count: number;
  is_selected: boolean;
  items: SimulateDiscountInvoiceItem[];
}

export interface SimulateDiscountModelSummary {
  model_id: string;
  model_code: string;
  description: string;
  quantity_pieces: number;
  unit_price: number;
  gross_total: number;
  original_discount_pct: number;
  invoice_numbers: number[];
}

export interface SimulateDiscountResponse {
  customer: {
    id: string;
    db_id?: number;
    name: string;
    phone: string;
    discount_percentage: number;
  };
  season?: {
    id: string;
    db_id?: number;
    name: string;
    status: AccountingSeasonStatus;
    is_current: boolean;
  } | null;
  total_returns_subtotal?: number;
  net_eligible_subtotal?: number;
  current_summary: {
    opening_balance: number;
    total_sales: number;
    total_returns: number;
    total_payments: number;
    total_adjustments: number;
    current_balance: number;
  };
  scope_summary: {
    invoices_count: number;
    total_invoices_in_season: number;
    total_pieces: number;
    subtotal: number;
    total_returns_subtotal?: number;
    net_eligible_subtotal?: number;
    current_discount_amount: number;
    current_net_total: number;
    effective_current_discount_pct: number;
  };
  invoices: SimulateDiscountInvoice[];
  models_summary: SimulateDiscountModelSummary[];
  comparisons: SimulateDiscountComparisonRow[];
}

export interface ApplyDiscountResponse {
  scope: 'future_only' | 'retroactive_credit_note';
  old_discount_percentage: number;
  new_discount_percentage: number;
  updated_customer_default: boolean;
  customer: AccountingCustomer;
  adjustment: AccountingCustomerAdjustment | null;
}

export interface CustomerAdjustmentHistoryEidSeason {
  season_id: string;
  season_db_id?: number;
  season_name: string;
  season_status: AccountingSeasonStatus;
  is_current: boolean;
  start_date: string;
  end_date: string;
  total_amount: number;
  count: number;
  items: AccountingCustomerAdjustment[];
}

export interface CustomerAdjustmentHistorySeason {
  season_id: string;
  season_db_id?: number;
  season_name: string;
  season_status: AccountingSeasonStatus;
  season_status_label: string;
  is_current: boolean;
  start_date: string;
  end_date: string;
  total_amount: number;
  total_retroactive_discount: number;
  total_clearance_break: number;
  total_eid_bonus: number;
  total_other_credit: number;
  count: number;
  adjustments: AccountingCustomerAdjustment[];
}

export interface CustomerAdjustmentHistoryResponse {
  customer: {
    id: string;
    db_id?: number;
    name: string;
    phone: string;
    discount_percentage: number;
  };
  totals: {
    total_all: number;
    total_retroactive_discount: number;
    total_clearance_break: number;
    total_eid_bonus: number;
    total_other_credit: number;
    count: number;
  };
  eid_bonuses_by_season: CustomerAdjustmentHistoryEidSeason[];
  seasons: CustomerAdjustmentHistorySeason[];
}

export interface CustomerPurchasedModelOption {
  model_id: string;
  model_db_id?: number;
  model_code: string;
  description: string;
  purchased_pieces: number;
  returned_pieces: number;
  net_purchased_pieces: number;
  unit_price: number;
  original_discount_pct: number;
  gross_total: number;
  invoice_ids: string[];
  invoice_numbers: number[];
}

export interface CustomerPurchasedModelsResponse {
  customer: {
    id: string;
    db_id?: number;
    name: string;
    phone: string;
    discount_percentage: number;
  };
  season?: {
    id: string;
    db_id?: number;
    name: string;
    status: AccountingSeasonStatus;
    is_current: boolean;
  } | null;
  models: CustomerPurchasedModelOption[];
}

export interface CustomerStatementEntry {
  id: string;
  entry_type: 'invoice' | 'sales_return' | 'payment' | 'adjustment';
  entry_type_label: string;
  adjustment_type?: CustomerAdjustmentType | '';
  document_number: number;
  document_label: string;
  date: string;
  created_at: string;
  description: string;
  payment_method: string;
  payment_method_label: string;
  reference_number: string;
  cheque_due_date: string;
  related_invoice_numbers?: number[];
  items_breakdown?: CustomerAdjustmentBreakdownItem[];
  notes: string;
  debit: number;
  credit: number;
  running_balance: number;
}

export interface CustomerStatementSummary {
  opening_balance?: number;
  total_sales: number;
  total_returns: number;
  total_payments: number;
  total_adjustments?: number;
  current_balance: number;
  active_invoices_count: number;
  active_returns_count: number;
  active_payments_count: number;
  active_adjustments_count?: number;
}

export interface CustomerStatementSeasonMeta {
  id: string;
  db_id?: number;
  name: string;
  status: AccountingSeasonStatus;
  status_label: string;
  is_current: boolean;
  start_date: string;
  end_date: string;
}

export interface CustomerStatementOpeningBalanceDetail {
  amount: number;
  debit: number;
  credit: number;
  balance_status: 'debit' | 'credit';
  balance_status_label: string;
  carried_from_season_id?: string | null;
  carried_from_season_name: string;
  date: string;
  notes: string;
}

export interface AccountingCustomerStatement {
  season?: CustomerStatementSeasonMeta | null;
  opening_balance_detail?: CustomerStatementOpeningBalanceDetail | null;
  customer: AccountingCustomer;
  summary: CustomerStatementSummary;
  entries: CustomerStatementEntry[];
  payments: AccountingCustomerPayment[];
  adjustments?: AccountingCustomerAdjustment[];
}

export interface AccountingReturnModelLookupResult {
  model_id: string;
  model_db_id?: number;
  model_code: string;
  description: string;
  unit_price: number;
  discount_percentage: number;
  total_purchased_pieces: number;
  total_returned_pieces: number;
  returnable_pieces: number;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
}

export interface AccountingSalesReturnItem {
  id?: string;
  db_id?: number;
  line_number: number;
  model_id: string;
  model_code: string;
  description: string;
  quantity_pieces: number;
  unit_price: number;
  line_total: number;
}

export interface AccountingSalesReturn {
  id: string;
  db_id?: number;
  return_number: number;
  season_id?: string | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  return_date: string;
  subtotal: number;
  returned_subtotal?: number;
  eligible_subtotal?: number;
  discount_percentage: number;
  discount_amount: number;
  prior_retroactive_discount?: number;
  total_amount: number;
  total_items_count: number;
  total_pieces_count: number;
  status: 'active' | 'cancelled';
  status_label: string;
  reason: string;
  notes: string;
  cancelled_at?: string | null;
  cancelled_at_display?: string;
  cancelled_by_id?: string;
  cancelled_by_name?: string;
  cancel_reason: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
  items: AccountingSalesReturnItem[];
}

export interface AccountingCustomerOption {
  id: string;
  db_id?: number;
  name: string;
  discount_percentage: number;
  phone: string;
  address: string;
}

export interface AccountingModelLookupResult {
  stock_id: string;
  model_id: string;
  model_db_id?: number;
  model_code: string;
  description: string;
  unit_price: number;
  available_pieces: number;
  total_received_pieces: number;
  total_sold_pieces: number;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  farsha_number: string;
  is_available: boolean;
  has_valid_price: boolean;
  warning: string;
}

export interface AccountingInvoiceItem {
  id?: string;
  db_id?: number;
  line_number: number;
  model_id: string;
  model_code: string;
  description: string;
  quantity_pieces: number;
  unit_price: number;
  line_total: number;
}

export interface AccountingInvoice {
  id: string;
  db_id?: number;
  invoice_number: number;
  season_id?: string | null;
  season_name?: string;
  season_status?: AccountingSeasonStatus | '';
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  factory_id?: string | null;
  factory_name: string;
  factory_logo_url: string;
  factory_subtitle?: string;
  factory_phone?: string;
  factory_address?: string;
  factory_invoice_note?: string;
  invoice_date: string;
  subtotal: number;
  returned_subtotal?: number;
  eligible_subtotal?: number;
  discount_percentage: number;
  discount_amount: number;
  prior_retroactive_discount?: number;
  total_amount: number;
  total_items_count: number;
  total_pieces_count: number;
  status: 'active' | 'cancelled';
  status_label: string;
  cancelled_at?: string | null;
  cancelled_at_display?: string;
  cancelled_by_id?: string;
  cancelled_by_name?: string;
  cancel_reason: string;
  notes: string;
  created_by_id?: string;
  created_by_name?: string;
  created_at?: string;
  created_at_display?: string;
  items: AccountingInvoiceItem[];
}

// =========================================================================
// لوحة المتابعة الصباحية للإدارة (Executive Dashboard + Dismiss/Snooze)
// =========================================================================
export type DashboardAlertCategory =
  | 'shortage'
  | 'delayed_production'
  | 'low_stock'
  | 'hr_pending';

export type DashboardAlertStatus = 'active' | 'snoozed' | 'dismissed' | 'resolved';

export type DashboardAlertActionType = 'snooze' | 'dismiss' | 'resolve' | 'reopen';

export interface ExecutiveAlertBase {
  alert_key: string;
  category: DashboardAlertCategory;
  source: string;
  source_label: string;
  title: string;
  details: string;
  date: string;
  target_tab: string;
  target_stage?: string;
  state_status: DashboardAlertStatus;
  woken_up: boolean;
  snooze_until?: string | null;
  action_note: string;
  updated_by_name?: string;
  updated_at?: string | null;
}

export interface ExecutiveShortageAlert extends ExecutiveAlertBase {
  category: 'shortage';
  model_id: string;
  model_pk: number;
  model_code: string;
  model_image: string;
  factory_id?: string | null;
  factory_name: string;
  part_type?: string;
  part_label?: string;
  stage_label: string;
  workshop_name?: string;
  expected_qty: number;
  actual_qty: number;
  shortage_qty: number;
  defect_qty?: number;
  is_temporarily_shelved?: boolean;
  shelved_note?: string;
}

export interface ExecutiveDelayedAlert extends ExecutiveAlertBase {
  category: 'delayed_production';
  model_id: string;
  model_pk: number;
  model_code: string;
  model_image: string;
  factory_id?: string | null;
  factory_name: string;
  workshop_name: string;
  stage_label: string;
  pieces_count: number;
  received_pieces: number;
  remaining_pieces: number;
  expected_delivery_date: string;
  days_delayed: number;
}

export interface ExecutiveLowStockAlert extends ExecutiveAlertBase {
  category: 'low_stock';
  item_id: string;
  item_name: string;
  item_code: string;
  hex_code?: string;
  unit: string;
  current_stock: number;
  available_stock: number;
  min_threshold: number;
  deficit: number;
}

export interface ExecutiveHRPendingAlert extends ExecutiveAlertBase {
  category: 'hr_pending';
  count: number;
  month_key: string;
  missing_punches_count?: number;
  pending_absences_count?: number;
  rows_count?: number;
}

export type ExecutiveAlertItem =
  | ExecutiveShortageAlert
  | ExecutiveDelayedAlert
  | ExecutiveLowStockAlert
  | ExecutiveHRPendingAlert;

export interface ExecutiveDashboardPayload {
  summary: {
    shortages_count: number;
    total_shortage_pieces: number;
    delayed_production_count: number;
    low_stock_count: number;
    hr_pending_count: number;
    woken_up_count: number;
    snoozed_count: number;
    dismissed_count: number;
    resolved_count: number;
    can_view_hr: boolean;
  };
  shortages: ExecutiveShortageAlert[];
  delayed_production: ExecutiveDelayedAlert[];
  low_stock: ExecutiveLowStockAlert[];
  hr_pending: ExecutiveHRPendingAlert[];
  snoozed_items: ExecutiveAlertItem[];
  dismissed_items: ExecutiveAlertItem[];
  resolved_items: ExecutiveAlertItem[];
  generated_at: string;
}

// =========================================================================
// تقرير التكلفة والربحية لكل موديل (صلاحية عليا)
// =========================================================================
export interface ModelCostingBreakdownItem {
  label?: string;
  workshop?: string;
  print_type?: string;
  piece_label?: string;
  qty: number;
  unit?: string;
  unit_price: number;
  total: number;
  operation?: string;
  is_issued?: boolean;
}

export interface ModelCostingRow {
  model_id: string;
  model_pk: number;
  model_code: string;
  model_type: string;
  model_image: string;
  status: string;
  factory_id?: string | null;
  factory_name: string;
  actual_pieces: number;
  pieces_source: string;
  fabric_cost: number;
  accessories_cost: number;
  printing_cost: number;
  sewing_cost: number;
  packaging_cost: number;
  total_cost: number;
  cost_per_piece: number;
  selling_price: number;
  is_priced: boolean;
  profit_per_piece: number | null;
  profit_margin_percent: number | null;
  total_expected_profit: number | null;
  profit_status: 'healthy' | 'low_margin' | 'loss' | 'unpriced';
  missing_cost_warnings: string[];
  cost_breakdown_pct: {
    fabric: number;
    accessories: number;
    printing: number;
    sewing: number;
    packaging: number;
  };
  breakdown: {
    fabric: ModelCostingBreakdownItem[];
    accessories: ModelCostingBreakdownItem[];
    printing: ModelCostingBreakdownItem[];
    sewing: ModelCostingBreakdownItem[];
    packaging: ModelCostingBreakdownItem[];
  };
  created_at: string;
}

export interface ModelCostingReportPayload {
  summary: {
    models_count: number;
    priced_models_count: number;
    unpriced_models_count: number;
    avg_cost_per_piece: number;
    avg_profit_margin_percent: number;
    top_profit_model: {
      model_id: string;
      model_code: string;
      factory_name: string;
      profit_per_piece: number | null;
      profit_margin_percent: number | null;
      total_expected_profit: number | null;
    } | null;
    loss_models_count: number;
    loss_or_low_margin_count: number;
    low_margin_threshold_percent: number;
    total_cost_all_models: number;
    total_expected_profit_all_models: number;
  };
  factories: Array<{ id: string; name: string }>;
  models: ModelCostingRow[];
  generated_at: string;
}

// ---------------------------------------------------------------------------
// نظام الرسائل والشات الداخلي المتكامل للمصنع
// ---------------------------------------------------------------------------
export type ChatConversationType = 'direct' | 'group';
export type ChatMessageType = 'text' | 'image' | 'voice' | 'model_card';
export type ChatTypingMode = '' | 'typing' | 'recording';
export type ChatReactionEmoji = '👍' | '✅' | '👀';

export interface ChatContact {
  id: string;
  user_key: string;
  username: string;
  real_name: string;
  role: string;
  avatar?: string;
  is_online: boolean;
  last_seen_at?: string | null;
}

export interface ChatMember {
  user_key: string;
  user_id: string;
  username: string;
  real_name: string;
  role: string;
  avatar?: string;
  is_admin: boolean;
  is_online: boolean;
  last_seen_at?: string | null;
  last_read_at?: string | null;
  joined_at?: string | null;
}

export interface ChatLastMessagePreview {
  id: number;
  sender_key: string;
  sender_name: string;
  message_type: ChatMessageType;
  preview: string;
  is_deleted: boolean;
  created_at?: string | null;
}

export type ChatBotAlertTopic = 'shortages' | 'low_stock' | 'stage_ready';

export const CHAT_BOT_ALERT_TOPIC_META: Array<{
  key: ChatBotAlertTopic;
  label: string;
  description: string;
  emoji: string;
}> = [
  {
    key: 'shortages',
    label: 'تنبيهات العجوزات',
    description: 'عند تسجيل عجز أو هالك في الفرز أو الدَست',
    emoji: '⚠️'
  },
  {
    key: 'low_stock',
    label: 'نواقص الخامات',
    description: 'عند هبوط رصيد قماش أو إكسسوار تحت حد الأمان',
    emoji: '📉'
  },
  {
    key: 'stage_ready',
    label: 'جاهزية المراحل',
    description: 'عند انتقال موديل للطباعة أو المكن أو الدَست',
    emoji: '🚀'
  }
];

export interface ChatConversation {
  id: number;
  conversation_type: ChatConversationType;
  title: string;
  display_name: string;
  created_by_key: string;
  created_by_name: string;
  members: ChatMember[];
  members_count: number;
  other_member: ChatMember | null;
  unread_count: number;
  unread_mentions_count?: number;
  is_muted?: boolean;
  auto_alert_topics?: ChatBotAlertTopic[];
  last_message: ChatLastMessagePreview | null;
  last_message_at?: string | null;
  can_manage_members: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface ChatModelCardSnapshot {
  id: string;
  model_pk?: number | null;
  model_code: string;
  image: string;
  factory_id?: string | null;
  factory_name: string;
  status: string;
  model_type: string;
  description: string;
}

export interface ChatReplyPreview {
  id: number;
  sender_key: string;
  sender_name: string;
  message_type: ChatMessageType;
  preview: string;
  is_deleted: boolean;
}

export interface ChatMessageReactionGroup {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
  users: Array<{ user_key: string; user_name: string }>;
  user_names: string[];
}

export interface ChatMessageAckEntry {
  user_key: string;
  user_name: string;
  acknowledged_at: string | null;
}

export interface ChatMessagePendingAckUser {
  user_key: string;
  user_name: string;
}

export interface ChatMessage {
  id: number;
  conversation_id: number;
  sender_key: string;
  sender_name: string;
  is_bot?: boolean;
  message_type: ChatMessageType;
  content: string;
  media_url: string;
  audio_duration_seconds: number | null;
  attached_model_id?: string;
  attached_model_snapshot?: ChatModelCardSnapshot | null;
  reply_to_id?: number | null;
  reply_to?: ChatReplyPreview | null;
  is_forwarded?: boolean;
  mentioned_user_keys?: string[];
  mentions_all?: boolean;
  is_pinned?: boolean;
  pinned_at?: string | null;
  pinned_by_name?: string;
  require_ack?: boolean;
  ack_count?: number;
  total_recipients?: number;
  has_acked?: boolean;
  acked_by?: ChatMessageAckEntry[];
  acked_names?: string[];
  pending_by?: ChatMessagePendingAckUser[];
  pending_names?: string[];
  reactions?: ChatMessageReactionGroup[];
  is_saved?: boolean;
  read_by_count?: number;
  read_by_names?: string[];
  is_read_by_all?: boolean;
  is_deleted: boolean;
  deleted_at?: string | null;
  can_delete: boolean;
  can_hard_delete?: boolean;
  delete_deadline_at?: string | null;
  created_at: string;
}

export interface ChatSavedMessageItem {
  id: number;
  saved_at: string | null;
  conversation_id: number;
  conversation_type: ChatConversationType;
  conversation_title: string;
  message: ChatMessage;
}

export interface ChatConversationMediaResponse {
  conversation_id: number;
  images: ChatMessage[];
  voices: ChatMessage[];
  model_cards: ChatMessage[];
  counts: {
    images: number;
    voices: number;
    model_cards: number;
  };
}

export interface ChatDeletedAuditMessage {
  id: number;
  conversation_id: number;
  conversation_type: ChatConversationType;
  conversation_title: string;
  sender_key: string;
  sender_name: string;
  message_type: ChatMessageType;
  content: string;
  original_content: string;
  media_url: string;
  media_storage_key: string;
  audio_duration_seconds: number | null;
  attached_model_id?: string;
  attached_model_snapshot?: ChatModelCardSnapshot | null;
  created_at: string | null;
  deleted_at: string | null;
  deleted_by_key: string;
  deleted_by_name: string;
  purge_after: string | null;
  remaining_seconds: number;
  remaining_hours: number;
}

export interface ChatIncomingRing {
  id: number;
  conversation_id: number | null;
  sender_key: string;
  sender_name: string;
  created_at: string | null;
  expires_at: string | null;
}

export interface ChatTypingEntry {
  user_key: string;
  user_name: string;
  mode: 'typing' | 'recording';
}

export interface ChatPulseMessageSummary {
  id: number;
  conversation_id: number;
  sender_key: string;
  sender_name: string;
  message_type: ChatMessageType;
  preview: string;
  is_muted_conversation?: boolean;
  mentions_me?: boolean;
  should_play_sound?: boolean;
  created_at: string | null;
}

export interface ChatPulseResponse {
  total_unread_count: number;
  unmuted_unread_count?: number;
  muted_unread_count?: number;
  unread_mentions_count?: number;
  per_conversation_unread: Record<string, number>;
  per_conversation_mentions?: Record<string, number>;
  muted_conversation_ids?: number[];
  latest_message_id: number | null;
  latest_message: ChatPulseMessageSummary | null;
  latest_alertable_message_id?: number | null;
  latest_alertable_message?: ChatPulseMessageSummary | null;
  incoming_rings: ChatIncomingRing[];
  online_user_keys: string[];
  last_seen_map: Record<string, string>;
  typing_map: Record<string, ChatTypingEntry[]>;
  server_time: string;
}

export interface ChatMediaUploadResponse {
  media_url: string;
  media_storage_key: string;
  message_type: 'image' | 'voice';
  size: number;
  content_type: string;
  audio_duration_seconds?: number | null;
}

// ===========================================================================
// Bundle A: Global Search (Cmd+K / Ctrl+K) + Model Chatter + Duplicate Model
// ===========================================================================
export interface GlobalSearchModelHit {
  id: string;
  model_code: string;
  description: string;
  model_type: string;
  factory_name: string;
  status: string;
  image: string;
}

export interface GlobalSearchEmployeeHit {
  id: string;
  name: string;
  employee_code: string;
  job_title: string;
  department_label: string;
  is_active: boolean;
  rank_level: number;
}

export interface GlobalSearchCustomerHit {
  id: string;
  name: string;
  phone: string;
  discount_percentage: number;
  is_active: boolean;
}

export interface GlobalSearchInvoiceHit {
  id: string;
  invoice_number: number;
  customer_id: string;
  customer_name: string;
  factory_name: string;
  invoice_date: string;
  total_amount: number;
  status: string;
}

export interface GlobalSearchFabricHit {
  id: string;
  name: string;
  description: string;
  unit: string;
  supplier: string;
  image: string;
}

export interface GlobalSearchAccessoryHit {
  id: string;
  code: string;
  name: string;
  type_name: string;
  unit: string;
  current_stock: number;
  min_threshold: number;
  image: string;
}

export interface GlobalSearchResponse {
  query: string;
  allowed_categories: {
    models: boolean;
    employees: boolean;
    customers: boolean;
    invoices: boolean;
    fabrics: boolean;
    accessories: boolean;
  };
  models: GlobalSearchModelHit[];
  employees: GlobalSearchEmployeeHit[];
  customers: GlobalSearchCustomerHit[];
  invoices: GlobalSearchInvoiceHit[];
  fabrics: GlobalSearchFabricHit[];
  accessories: GlobalSearchAccessoryHit[];
}

export interface ModelChatterItem {
  id: string;
  raw_id: string;
  entry_type: 'note' | 'system';
  stage: string;
  title: string;
  body: string;
  author_name: string;
  author_key: string;
  mentioned_user_keys: string[];
  attachment_url: string;
  details: Record<string, any>;
  timestamp_str: string;
  created_at: string;
}

export interface ModelChatterResponse {
  model_id: string;
  model_code: string;
  filter: 'all' | 'notes' | 'system';
  notes_count: number;
  system_count: number;
  total_count: number;
  items: ModelChatterItem[];
}

export interface DuplicateModelResponse extends DesignModel {
  copied_fabrics_count?: number;
  copied_accessories_count?: number;
  source_model_code?: string;
}

// ---------------------------------------------------------------------------
// Unified Tasks Hub (قائمة المهام — شخصية + تلقائية + موكلة + توقيف الموديل)
// ---------------------------------------------------------------------------
export type TaskUrgencyMode = 'urgent' | 'deadline' | 'not_urgent';
export type DelegatedTaskStatus =
  | 'open'
  | 'in_progress'
  | 'pending_approval'
  | 'completed'
  | 'cancelled';

export interface ModelStageHoldSummary {
  id: number;
  title: string;
  status: DelegatedTaskStatus;
  status_label: string;
  urgency_mode: TaskUrgencyMode;
  due_date: string | null;
  assignee_key: string;
  assignee_name: string;
  created_by_key: string;
  created_by_name: string;
  requires_manager_approval: boolean;
  blocked_stage_code: string;
  blocked_stage_label: string;
  blocked_routing_step_id: number | null;
  blocked_routing_step_label: string;
  display_gate_label: string;
}

export interface PersonalTaskItem {
  id: number;
  owner_key: string;
  title: string;
  notes: string;
  due_at: string | null;
  reminded_at: string | null;
  is_completed: boolean;
  completed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface FiredPersonalReminder {
  id: number;
  title: string;
  notes: string;
  due_at: string | null;
  reminded_at: string | null;
}

export interface PersonalReminderCheckResponse {
  ok: boolean;
  reminders_sent: number;
  reminders: FiredPersonalReminder[];
  checked_at: string;
}

export interface DelegatedTaskItem {
  id: number;
  title: string;
  description: string;
  created_by_id: string | null;
  created_by_key: string;
  created_by_name: string;
  assignee_id: string | null;
  assignee_key: string;
  assignee_name: string;
  assignee_ids?: string[];
  assignees?: Array<{
    id: string;
    key?: string;
    username: string;
    real_name: string;
    role?: string;
    avatar?: string;
    acknowledged_at?: string | null;
  }>;
  acknowledged_by?: Array<{
    key: string;
    name: string;
    acknowledged_at?: string;
    at?: string;
  }>;
  urgency_mode: TaskUrgencyMode;
  urgency_label: string;
  due_date: string | null;
  is_overdue: boolean;
  requires_ack: boolean;
  acknowledged_at: string | null;
  status: DelegatedTaskStatus;
  status_label: string;
  completion_note: string;
  completed_at: string | null;
  requires_manager_approval: boolean;
  approved_by_name: string;
  approved_at: string | null;
  rejection_note: string;
  closed_by_key?: string;
  closed_by_name?: string;
  closed_mode?: 'assignee' | 'delegator' | 'admin' | '';
  linked_model_id: string | null;
  linked_model_pk: number | null;
  linked_model_code: string;
  linked_model_image: string;
  linked_model_image_thumb?: string;
  linked_model_routing_mode: 'legacy' | 'custom';
  linked_model_ids?: string[];
  linked_models?: Array<{
    id: string;
    pk?: number;
    model_code: string;
    model_type?: string;
    factory_name?: string;
    status?: string;
    image?: string;
    image_thumb?: string;
    routing_mode?: 'legacy' | 'custom';
  }>;
  blocks_model_progression: boolean;
  blocked_stage_code: string;
  blocked_stage_label: string;
  blocked_routing_step_id: number | null;
  blocked_routing_step_label: string;
  display_gate_label: string;
  is_gate_active: boolean;
  gate_overridden_at: string | null;
  gate_overridden_by_name: string;
  gate_override_reason: string;
  image_url: string;
  image_key: string;
  audio_url: string;
  audio_key: string;
  audio_duration_sec: number | null;
  escalated_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface TaskAssigneeOption {
  id: string;
  pk: number;
  user_key: string;
  username: string;
  real_name: string;
  role_title: string;
  avatar: string;
}

export interface TasksSummaryResponse {
  permissions: {
    tasks_personal: boolean;
    tasks_automated: boolean;
    tasks_delegated: boolean;
    tasks_delegate: boolean;
    tasks_require_approval?: boolean;
  };
  personal_open_count: number;
  delegated_assigned_open_count: number;
  delegated_by_me_open_count: number;
  delegated_pending_approval_count: number;
  delegated_open_count: number;
  actionable_open_count?: number;
  automated_open_count: number;
  total_open_count: number;
  fired_personal_reminders?: FiredPersonalReminder[];
}

export interface TaskMediaUploadResponse {
  url: string;
  key: string;
  size: number;
  content_type: string;
  media_type: 'image' | 'voice';
  storage?: 'r2' | 'local';
  audio_duration_sec?: number;
}

// ============================================================================
// Phase 2: Web Push (VAPID) + Custom Notification Sound Center
// ============================================================================

export type NotificationSoundKey =
  | 'crystal_chime'
  | 'double_ping'
  | 'sharp_bell'
  | 'urgent_alert'
  | 'classic_ring'
  | 'silent'
  | 'custom_short'
  | 'custom_ring';

export type NotificationSoundCategory = 'chat' | 'task' | 'buzz';
export type CustomSoundSlot = 'short' | 'ring';

export interface UserNotificationPreference {
  owner_key?: string;
  chat_sound: NotificationSoundKey;
  task_sound: NotificationSoundKey;
  buzz_sound: NotificationSoundKey;
  volume: number;
  show_in_app_toasts: boolean;
  push_enabled: boolean;
  include_automated_in_task_badge: boolean;
  has_custom_short_sound?: boolean;
  custom_short_sound_name?: string;
  has_custom_ring_sound?: boolean;
  custom_ring_sound_name?: string;
  updated_at?: string | null;
}

export interface CustomSoundUploadResponse {
  ok: boolean;
  slot: CustomSoundSlot;
  filename: string;
  size: number;
  preferences: UserNotificationPreference;
}

export interface CustomSoundDeleteResponse {
  ok: boolean;
  slot: CustomSoundSlot;
  preferences: UserNotificationPreference;
}

export interface CustomUiIconItem {
  svg: string;
  use_current_color: boolean;
  updated_by_name?: string;
  updated_at?: string | null;
}

export type CustomUiIconsMap = Record<string, CustomUiIconItem>;

export interface CustomUiIconsResponse {
  icons: CustomUiIconsMap;
}

export interface WebPushConfigResponse {
  enabled: boolean;
  vapid_public_key: string;
  subscribed_count: number;
}

export interface WebPushSubscribeResponse {
  ok: boolean;
  id: number;
  owner_key: string;
  subscribed_count: number;
}

export interface WebPushUnsubscribeResponse {
  ok: boolean;
  deactivated: number;
  subscribed_count: number;
}

export interface WebPushTestResponse {
  sent: number;
  failed: number;
  deactivated?: number;
  subscribed_count: number;
  detail?: string;
}

export type InAppToastCategory = 'chat' | 'task' | 'escalation' | 'buzz';

export interface InAppNotificationToast {
  id: string;
  category: InAppToastCategory;
  title: string;
  body: string;
  createdAt: number;
  sticky?: boolean;
  targetTab?: string;
  targetSubTab?: string;
  conversationId?: number | null;
  tag?: string;
}

// --- Sudo-Only Backup & Restore Center ---
export interface BackupMediaStats {
  public_files_count: number;
  private_files_count: number;
  trash_files_count: number;
  public_bytes?: number;
  private_bytes?: number;
  trash_bytes?: number;
  active_media_bytes?: number;
  total_media_bytes: number;
}

export interface BackupDiskUsage {
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
}

export interface BackupRemoteSyncStatus {
  status?: 'synced' | 'offline_pending_retry' | 'not_configured' | string;
  pending_sync?: boolean;
  synced_at?: string | null;
  synced_at_cairo?: string | null;
  last_attempt_at_cairo?: string | null;
  last_local_backup_at_cairo?: string | null;
  last_error?: string;
  retry_count?: number;
  slot?: string;
  files_synced?: number;
  remote_target?: string;
  message?: string;
  [key: string]: any;
}

export interface BackupSnapshotRowCounts {
  models?: number;
  fabrics?: number;
  accessories?: number;
  users?: number;
  invoices?: number;
  audit_logs?: number;
  [key: string]: number | undefined;
}

export interface BackupSnapshotItem {
  filename: string;
  category: 'db' | 'bundles' | 'pre_restore_safety' | string;
  relative_path: string;
  full_path?: string;
  created_at: string;
  size_bytes: number;
  sha256: string;
  label: string;
  format: 'pg_custom' | 'django_json_gz' | 'full_tar_gz' | string;
  row_counts: BackupSnapshotRowCounts;
  include_trash?: boolean;
  media_files_count?: number;
}

export interface BackupCenterStatusResponse {
  active_storage_backend: 'local' | 's3' | string;
  backup_root: string;
  media_root: string;
  media_stats: BackupMediaStats;
  disk_usage: BackupDiskUsage;
  pg_dump_available: boolean;
  last_remote_sync: BackupRemoteSyncStatus | null;
  schedule_slots_cairo: string[];
  snapshots: BackupSnapshotItem[];
}

export interface BackupSnapshotCreateResponse {
  ok: boolean;
  snapshot: BackupSnapshotItem;
  db: BackupSnapshotItem;
  bundle: BackupSnapshotItem | null;
}

export type BackupDownloadMode = 'fresh_db' | 'fresh_full_bundle' | 'existing_snapshot';

export interface BackupDownloadTicketResponse {
  download_url: string;
  expires_in_seconds: number;
  mode: BackupDownloadMode;
}

export interface AiUsageMonthlyStats {
  month_calls: number;
  month_success_calls: number;
  month_input_tokens: number;
  month_output_tokens: number;
  avg_latency_ms: number;
}

export interface AiStatusResponse {
  configured: boolean;
  enabled: boolean;
  ready: boolean;
  model: string;
  stats?: AiUsageMonthlyStats;
}

export interface AiSettingsUpdatePayload {
  ai_enabled?: boolean;
  ai_model?: string;
}

export interface AiTestConnectionResponse {
  ok: boolean;
  model: string;
  latency_ms: number;
  message: string;
  error_code?: string;
}

export type AiFabricScanPartType = 'top' | 'bottom' | 'full' | 'other';

export interface AiScannedFabricItem {
  detected_code: string;
  normalized_code: string;
  part_type: AiFabricScanPartType;
  intended_part: FabricIntendedPart;
  color_ar: string;
  outfit_index: number;
  matched: boolean;
  fabric_id?: string;
  fabric_name?: string;
  fabric_unit?: string;
  fabric_color_id?: string;
  fabric_color_code?: string;
  fabric_color_name?: string;
  fabric_color_hex?: string;
  available_stock?: number;
  warning?: string;
}

export interface AiScanModelFabricsResponse {
  items: AiScannedFabricItem[];
  matched_count: number;
  unmatched_count: number;
  model: string;
}


