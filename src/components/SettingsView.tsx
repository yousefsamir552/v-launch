import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { useBranding } from '../context/BrandingContext';
import { api } from '../api/client';
import {
  Ruler,
  Building2,
  Users,
  ShieldCheck,
  Shield,
  Plus,
  Trash2,
  Sliders,
  History,
  Globe,
  Upload,
  Save,
  MessageCircle,
  FileText,
  Sparkles,
  RotateCcw,
  Lock,
  Pencil,
  Check,
  X,
  Factory,
  LayoutGrid,
  PanelLeft,
  Palette,
  Search,
  Keyboard,
  Bell,
  Database,
  Download,
  Layers,
  Loader2,
  Phone,
  MapPin,
  ImageOff,
  Sun,
  Moon,
  ShieldAlert,
  Settings,
  ChevronLeft,
  ArrowRight,
  Wand2
} from 'lucide-react';
import {
  NavigationMode,
  SettingsLayoutMode,
  User,
  WorkshopType,
  WORKSHOP_TYPE_KEYS,
  WORKSHOP_TYPE_LABELS
} from '../types';
import { EditUserModal } from './EditUserModal';
import { RoleManagementSection, DEFAULT_PERMISSIONS } from './RoleManagementSection';
import { AccessoryGroupsManager } from './AccessoryGroupsManager';
import { FactoryBrandsSection } from './FactoryBrandsSection';
import { NotificationSoundSettingsPanel } from './NotificationSoundSettingsPanel';
import { CustomIconsManagerSection } from './CustomIconsManagerSection';
import { MaterialAnomalyMonitorView } from './MaterialAnomalyMonitorView';
import { AuditLogsView } from './AuditLogsView';
import { SettingsSectionSwitcher } from './SettingsSectionSwitcher';
import { ResetNavLayoutModal } from './ResetNavLayoutModal';
import { toLatinDigits } from '../utils/latinDigits';
import {
  EffectiveSettingsMode,
  flattenSettingsSections,
  getAuthorizedSettingsGroups,
  getDefaultSettingsTab,
  isValidSettingsTabId,
  SettingsTabId
} from '../utils/settingsCatalog';
import {
  getQuickSearchSecondaryShortcutLabel,
  getQuickSearchShortcutLabel,
  isMacPlatform
} from '../utils/keyboardShortcuts';

interface SettingsViewProps {
  onOpenLogs: () => void;
  onOpenNavCards?: () => void;
  onOpenGlobalSearch?: () => void;
  onOpenModelCutting?: (modelId: string) => void;
  onOpenModelDetails?: (modelId: string) => void;
  effectiveMode: EffectiveSettingsMode;
  activeTab: SettingsTabId;
  onSelectTab: (tabId: SettingsTabId) => void;
  hubView: 'hub' | 'section';
  onChangeHubView: (view: 'hub' | 'section') => void;
  onExitSettings: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  onOpenLogs: _onOpenLogs,
  onOpenNavCards,
  onOpenGlobalSearch,
  onOpenModelCutting,
  onOpenModelDetails,
  effectiveMode,
  activeTab,
  onSelectTab,
  hubView,
  onChangeHubView,
  onExitSettings
}) => {
  const {
    roles,
    sizeDefs,
    suppliers,
    workshops,
    users,
    globalSettings,
    updateGlobalSettings,
    addSizeDef,
    updateSizeDef,
    deleteSizeDef,
    addSupplier,
    updateSupplier,
    deleteSupplier,
    addWorkshop,
    updateWorkshop,
    deleteWorkshop,
    addFlashMessage,
    addUser,
    deleteUser,
    toggleUserActive,
    updateUserPermissionsAndPassword,
    canManagePermissions,
    canManageUsers,
    canManageSuppliers,
    canManageSizes,
    canViewAuditLogs,
    canViewGlobalSettings,
    canEditHeaderSettings,
    canEditMessageTemplates,
    canCustomizeNavigation,
    canViewMaterialAnomalies,
    materialAnomalyOpenCount,
    uiPreferences,
    updateUiPreferences,
    currentUser,
    visibleRankOptions,
    visibleRankLevels,
    rankLabelFor,
    currentUserRank,
    isRoleAssignable,
    getCreatedDescendants,
    exportFullBackupZip,
    refreshState
  } = useApp();
  const {
    branding,
    updateBranding,
    uploadBrandingLogo,
    removeBrandingLogo
  } = useBranding();

  // Strictly filter out sudo so regular users never see or know of sudo (Task 2)
  // + كل مستخدم يرى فقط من هم أقل منه في نطاق الرؤية (ورتبته هو شخصياً).
  const visibleUsers = users.filter((u) => {
    if (u.username?.toLowerCase() === 'sudo' || u.is_sudo) return false;
    if (currentUserRank === 0) return true;
    const userRank = Number(u.rank_level ?? 3);
    if (userRank === 0) return false;
    return visibleRankLevels().includes(userRank as 0 | 1 | 2 | 3) || u.id === currentUser?.id;
  });

  const hasUsersPerm = canManageUsers();
  const hasRolesPerm = canManagePermissions();
  const hasGlobalSettingsPerm = canViewGlobalSettings();
  const hasSizesOrSuppliersPerm = canManageSizes() || canManageSuppliers();
  const hasAuditLogsPerm = canViewAuditLogs();
  const hasNavCustomizePerm = canCustomizeNavigation();
  const hasMaterialAnomalyPerm = canViewMaterialAnomalies();

  const authorizedGroups = useMemo(
    () =>
      getAuthorizedSettingsGroups({
        hasUsersPerm,
        hasRolesPerm,
        hasAuditLogsPerm,
        hasMaterialAnomalyPerm,
        hasSizesOrSuppliersPerm,
        hasGlobalSettingsPerm,
        hasNavCustomizePerm,
        visibleUsersCount: visibleUsers.length,
        materialAnomalyOpenCount,
        accessoryGroupsCount: (globalSettings.accessory_groups || []).length
      }),
    [
      hasUsersPerm,
      hasRolesPerm,
      hasAuditLogsPerm,
      hasMaterialAnomalyPerm,
      hasSizesOrSuppliersPerm,
      hasGlobalSettingsPerm,
      hasNavCustomizePerm,
      visibleUsers.length,
      materialAnomalyOpenCount,
      globalSettings.accessory_groups
    ]
  );

  const authorizedFlat = useMemo(
    () => flattenSettingsSections(authorizedGroups),
    [authorizedGroups]
  );

  // Ensure activeTab is always permitted (strict 100% permission gating)
  const resolvedActiveTab: SettingsTabId = useMemo(() => {
    if (authorizedFlat.some((item) => item.id === activeTab)) {
      return activeTab;
    }
    return getDefaultSettingsTab(authorizedGroups);
  }, [activeTab, authorizedFlat, authorizedGroups]);

  useEffect(() => {
    if (resolvedActiveTab !== activeTab) {
      onSelectTab(resolvedActiveTab);
    }
  }, [resolvedActiveTab, activeTab, onSelectTab]);

  // Card Hub instant search state
  const [hubSearchQuery, setHubSearchQuery] = useState('');
  const filteredHubGroups = useMemo(() => {
    const clean = toLatinDigits(hubSearchQuery).trim().toLowerCase();
    if (!clean) return authorizedGroups;
    return authorizedGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          const haystack = `${item.label} ${item.description} ${group.title} ${item.keywords.join(' ')}`.toLowerCase();
          return haystack.includes(clean);
        })
      }))
      .filter((group) => group.items.length > 0);
  }, [authorizedGroups, hubSearchQuery]);

  // Navigation & UI Customization Form State
  const [navModeDraft, setNavModeDraft] = useState<NavigationMode>(uiPreferences.nav_mode);
  const [accordionModeDraft, setAccordionModeDraft] = useState<boolean>(
    uiPreferences.accordion_mode
  );
  const [settingsLayoutModeDraft, setSettingsLayoutModeDraft] = useState<SettingsLayoutMode>(
    uiPreferences.settings_layout_mode
  );
  const [savingNavPrefs, setSavingNavPrefs] = useState(false);
  const [resetLayoutModalOpen, setResetLayoutModalOpen] = useState(false);
  const [resettingLayout, setResettingLayout] = useState(false);

  const quickSearchShortcut = useMemo(() => getQuickSearchShortcutLabel(), []);
  const quickSearchSecondaryShortcut = useMemo(() => getQuickSearchSecondaryShortcutLabel(), []);
  const isMac = useMemo(() => isMacPlatform(), []);

  useEffect(() => {
    setNavModeDraft(uiPreferences.nav_mode);
    setAccordionModeDraft(uiPreferences.accordion_mode);
    setSettingsLayoutModeDraft(uiPreferences.settings_layout_mode);
  }, [
    uiPreferences.nav_mode,
    uiPreferences.accordion_mode,
    uiPreferences.settings_layout_mode
  ]);

  const handleSaveNavigationPreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingNavPrefs || !hasNavCustomizePerm) return;
    setSavingNavPrefs(true);
    try {
      const result = await updateUiPreferences({
        nav_mode: navModeDraft,
        accordion_mode: accordionModeDraft,
        settings_layout_mode: settingsLayoutModeDraft
      });
      if (result.success) {
        addFlashMessage('تم حفظ وتطبيق تفضيلات التنقل والواجهة بنجاح', 'success');
      } else {
        addFlashMessage(result.message || 'تعذر حفظ تفضيلات التنقل والواجهة', 'danger');
      }
    } finally {
      setSavingNavPrefs(false);
    }
  };

  const handleConfirmResetNavLayout = async () => {
    if (resettingLayout || !hasNavCustomizePerm) return;
    setResettingLayout(true);
    try {
      const result = await updateUiPreferences({ cards_layout: null });
      if (result.success) {
        setResetLayoutModalOpen(false);
        addFlashMessage('تمت إعادة ترتيب ومجموعات كروت التنقل إلى الشكل الأصلي بنجاح', 'success');
      } else {
        addFlashMessage(result.message || 'تعذر إعادة التخطيط إلى الشكل الأصلي', 'danger');
      }
    } finally {
      setResettingLayout(false);
    }
  };

  const handleOpenSettingsSection = (tabId: SettingsTabId) => {
    if (!isValidSettingsTabId(tabId)) return;
    onSelectTab(tabId);
    onChangeHubView('section');
  };

  // Size Form & Edit State
  const [sizeName, setSizeName] = useState('');
  const [sizeValues, setSizeValues] = useState('');
  const [editingSizeId, setEditingSizeId] = useState<string | null>(null);
  const [editSizeName, setEditSizeName] = useState('');
  const [editSizeValues, setEditSizeValues] = useState('');

  // Supplier Form & Edit State
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supGroupLink, setSupGroupLink] = useState('');
  const [editingSupId, setEditingSupId] = useState<string | null>(null);
  const [editSupName, setEditSupName] = useState('');
  const [editSupPhone, setEditSupPhone] = useState('');
  const [editSupGroupLink, setEditSupGroupLink] = useState('');

  // Workshop Form & Edit State
  const [wrkName, setWrkName] = useState('');
  const [wrkPhone, setWrkPhone] = useState('');
  const [wrkGroupLink, setWrkGroupLink] = useState('');
  const [wrkTypes, setWrkTypes] = useState<WorkshopType[]>([]);
  const [wrkNotes, setWrkNotes] = useState('');
  const [editingWrkId, setEditingWrkId] = useState<string | null>(null);
  const [editWrkName, setEditWrkName] = useState('');
  const [editWrkPhone, setEditWrkPhone] = useState('');
  const [editWrkGroupLink, setEditWrkGroupLink] = useState('');
  const [editWrkTypes, setEditWrkTypes] = useState<WorkshopType[]>([]);
  const [editWrkNotes, setEditWrkNotes] = useState('');

  // User Form State
  const [realName, setRealName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const rankOptions = visibleRankOptions();
  // الأدوار القابلة للإسناد: لا يمكن إسناد دور مستواه مساوٍ أو أعلى من مستواك،
  // ولا دور يحمل صلاحيات (أو حقوق تفويض) لا تملكها أنت (منع تصعيد الصلاحيات).
  const assignableRoles = roles.filter((r) => {
    const roleRank = Number(r.rank_level ?? 3);
    return (
      roleRank !== 0 &&
      visibleRankLevels().includes(roleRank as 0 | 1 | 2 | 3) &&
      isRoleAssignable(r)
    );
  });
  const [selectedRoleId, setSelectedRoleId] = useState<string>(assignableRoles[0]?.id || '');
  const [newUserRank, setNewUserRank] = useState<number>(
    () => Number(visibleRankOptions()[visibleRankOptions().length - 1]?.value ?? 3)
  );

  // White-Label Factory Branding Form State (Main Factory + Footer + Dual Light/Dark Logo)
  const [wlCompanyName, setWlCompanyName] = useState(branding.company_name || 'Joneer');
  const [wlCompanySubtitle, setWlCompanySubtitle] = useState(branding.company_subtitle || '');
  const [wlCompanyPhone, setWlCompanyPhone] = useState(branding.company_phone || '');
  const [wlCompanyAddress, setWlCompanyAddress] = useState(branding.company_address || '');
  const [wlFooterTitle, setWlFooterTitle] = useState(globalSettings.footer_title || '');
  const [wlCopyrightText, setWlCopyrightText] = useState(globalSettings.copyright_text || '');
  const [wlSaving, setWlSaving] = useState(false);
  const [wlUploadingVariant, setWlUploadingVariant] = useState<'light' | 'dark' | null>(null);
  const [wlRemovingVariant, setWlRemovingVariant] = useState<'light' | 'dark' | null>(null);
  const [wlLogoError, setWlLogoError] = useState('');

  useEffect(() => {
    setWlCompanyName(branding.company_name || 'Joneer');
    setWlCompanySubtitle(branding.company_subtitle || '');
    setWlCompanyPhone(branding.company_phone || '');
    setWlCompanyAddress(branding.company_address || '');
  }, [branding]);

  useEffect(() => {
    setWlFooterTitle(globalSettings.footer_title || '');
    setWlCopyrightText(globalSettings.copyright_text || '');
  }, [globalSettings.footer_title, globalSettings.copyright_text]);

  const hasExplicitLightLogo = Boolean(
    globalSettings.has_light_logo ?? globalSettings.company_logo ?? branding.company_logo_light_url
  );
  const hasExplicitDarkLogo = Boolean(
    globalSettings.has_dark_logo ?? globalSettings.company_logo_dark
  );

  const handleSaveWhiteLabelBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditHeaderSettings() || wlSaving) return;
    const cleanName = wlCompanyName.trim();
    if (!cleanName) {
      addFlashMessage('يرجى إدخال اسم المصنع / النظام', 'warning');
      return;
    }
    setWlSaving(true);
    try {
      await updateBranding({
        company_name: cleanName,
        company_subtitle: wlCompanySubtitle.trim(),
        company_phone: toLatinDigits(wlCompanyPhone).trim(),
        company_address: wlCompanyAddress.trim(),
        footer_title: wlFooterTitle.trim(),
        copyright_text: wlCopyrightText.trim()
      });
      addFlashMessage('تم حفظ هوية المصنع وتطبيقها في كامل النظام والمطبوعات بنجاح', 'success');
      refreshState();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ هوية المصنع', 'danger');
    } finally {
      setWlSaving(false);
    }
  };

  const handleUploadWhiteLabelLogo =
    (variant: 'light' | 'dark') => async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !canEditHeaderSettings()) return;
      setWlLogoError('');
      setWlUploadingVariant(variant);
      try {
        await uploadBrandingLogo(file, variant);
        addFlashMessage(
          variant === 'dark'
            ? 'تم رفع وتحديث شعار الوضع الداكن على السحابة بنجاح'
            : 'تم رفع وتحديث شعار الوضع الفاتح والمطبوعات على السحابة بنجاح',
          'success'
        );
        refreshState();
      } catch (err: any) {
        const msg = err?.message || 'فشل رفع شعار المصنع. يرجى المحاولة مرة أخرى.';
        setWlLogoError(msg);
        addFlashMessage(msg, 'danger');
      } finally {
        setWlUploadingVariant(null);
      }
    };

  const handleRemoveWhiteLabelLogo = async (variant: 'light' | 'dark') => {
    if (!canEditHeaderSettings() || wlRemovingVariant || wlUploadingVariant) return;
    setWlLogoError('');
    setWlRemovingVariant(variant);
    try {
      await removeBrandingLogo(variant);
      addFlashMessage(
        variant === 'dark'
          ? 'تمت إزالة شعار الوضع الداكن (سيُستخدم الشعار الفاتح تلقائياً إن وُجد)'
          : 'تمت إزالة شعار الوضع الفاتح والمطبوعات',
        'info'
      );
      refreshState();
    } catch (err: any) {
      const msg = err?.message || 'تعذر إزالة شعار المصنع';
      setWlLogoError(msg);
      addFlashMessage(msg, 'danger');
    } finally {
      setWlRemovingVariant(null);
    }
  };

  // Default Message & Sewing Instructions Templates State
  const [whatsappTemplate, setWhatsappTemplate] = useState(globalSettings.whatsapp_supplier_template);
  const [sewingInstructions, setSewingInstructions] = useState(globalSettings.default_sewing_instructions);
  const [internalTemplates, setInternalTemplates] = useState<string[]>(
    globalSettings.internal_message_templates || []
  );
  const [newInternalTemplate, setNewInternalTemplate] = useState('');

  useEffect(() => {
    setWhatsappTemplate(globalSettings.whatsapp_supplier_template || '');
    setSewingInstructions(globalSettings.default_sewing_instructions || '');
    setInternalTemplates(globalSettings.internal_message_templates || []);
  }, [globalSettings]);

  useEffect(() => {
    if (!selectedRoleId && roles.length > 0) {
      setSelectedRoleId(roles[0].id);
    }
  }, [roles, selectedRoleId]);

  // User modal edit state
  const [selectedUserForModal, setSelectedUserForModal] = useState<User | null>(null);

  const handleAddSize = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sizeName.trim() || !sizeValues.trim()) return;
    addSizeDef(sizeName.trim(), sizeValues.trim());
    setSizeName('');
    setSizeValues('');
  };

  const handleStartEditSize = (id: string, currentName: string, currentValues: string) => {
    setEditingSizeId(id);
    setEditSizeName(currentName);
    setEditSizeValues(currentValues);
  };

  const handleSaveEditSize = (id: string) => {
    if (!editSizeName.trim() || !editSizeValues.trim()) return;
    updateSizeDef(id, editSizeName.trim(), editSizeValues.trim());
    setEditingSizeId(null);
  };

  const handleAddSupplier = (e: React.FormEvent) => {
    e.preventDefault();
    if (!supName.trim()) return;
    addSupplier(supName.trim(), supPhone.trim(), supGroupLink.trim());
    setSupName('');
    setSupPhone('');
    setSupGroupLink('');
  };

  const handleStartEditSupplier = (
    id: string,
    currentName: string,
    currentPhone: string,
    currentGroupLink?: string
  ) => {
    setEditingSupId(id);
    setEditSupName(currentName);
    setEditSupPhone(currentPhone || '');
    setEditSupGroupLink(currentGroupLink || '');
  };

  const handleSaveEditSupplier = (id: string) => {
    if (!editSupName.trim()) return;
    updateSupplier(id, editSupName.trim(), editSupPhone.trim(), editSupGroupLink.trim());
    setEditingSupId(null);
  };

  const toggleWorkshopType = (type: WorkshopType, current: WorkshopType[]): WorkshopType[] =>
    current.includes(type) ? current.filter((t) => t !== type) : [...current, type];

  const handleAddWorkshop = (e: React.FormEvent) => {
    e.preventDefault();
    if (!wrkName.trim()) return;
    if (wrkTypes.length === 0) {
      addFlashMessage('يرجى اختيار تخصص واحد على الأقل للورشة', 'danger');
      return;
    }
    addWorkshop({
      name: wrkName,
      phone: wrkPhone,
      whatsappGroupLink: wrkGroupLink,
      workshopType: wrkTypes,
      notes: wrkNotes
    });
    setWrkName('');
    setWrkPhone('');
    setWrkGroupLink('');
    setWrkTypes([]);
    setWrkNotes('');
  };

  const handleStartEditWorkshop = (workshop: {
    id: string;
    name: string;
    phone: string;
    whatsapp_group_link?: string;
    workshop_type: WorkshopType[];
    notes?: string;
  }) => {
    setEditingWrkId(workshop.id);
    setEditWrkName(workshop.name);
    setEditWrkPhone(workshop.phone || '');
    setEditWrkGroupLink(workshop.whatsapp_group_link || '');
    setEditWrkTypes(workshop.workshop_type || []);
    setEditWrkNotes(workshop.notes || '');
  };

  const handleSaveEditWorkshop = (id: string) => {
    if (!editWrkName.trim()) return;
    if (editWrkTypes.length === 0) {
      addFlashMessage('يرجى اختيار تخصص واحد على الأقل للورشة', 'danger');
      return;
    }
    updateWorkshop(id, {
      name: editWrkName,
      phone: editWrkPhone,
      whatsappGroupLink: editWrkGroupLink,
      workshopType: editWrkTypes,
      notes: editWrkNotes
    });
    setEditingWrkId(null);
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!realName.trim() || !username.trim() || !password) return;
    if (isCreatingUser) return;

    const effectiveRoleId = selectedRoleId || assignableRoles[0]?.id || '';
    const matchedRole = assignableRoles.find((r) => r.id === effectiveRoleId);

    setIsCreatingUser(true);
    try {
      const created = await addUser({
        real_name: realName.trim(),
        username: username.trim(),
        password,
        role: matchedRole ? matchedRole.name : 'موظف تشغيل',
        role_id: effectiveRoleId || undefined,
        is_active: true,
        rank_level: newUserRank,
        // كل الصلاحيات شخصية فقط افتراضياً؛ يحق للحساب تفويض ما يورّثه الدور فقط.
        delegatable_permissions: [],
        // نترك التخصيصات فارغة عند ربط الحساب بدور وظيفي حتى يرث تلقائياً أي تعديلات مستقبلية على الدور.
        permissions: matchedRole ? ({} as any) : { ...DEFAULT_PERMISSIONS }
      });

      // نفرّغ الفورم فقط بعد نجاح الحفظ الفعلي في قاعدة البيانات.
      if (created) {
        setRealName('');
        setUsername('');
        setPassword('');
      }
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleAddInternalTemplate = () => {
    if (!newInternalTemplate.trim()) return;
    setInternalTemplates((prev) => [...prev, newInternalTemplate.trim()]);
    setNewInternalTemplate('');
  };

  const handleRemoveInternalTemplate = (index: number) => {
    setInternalTemplates((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSaveMessageTemplates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditMessageTemplates()) return;
    await updateGlobalSettings({
      whatsapp_supplier_template: whatsappTemplate,
      default_sewing_instructions: sewingInstructions,
      internal_message_templates: internalTemplates
    });
  };

  // -------------------------------------------------------------------------
  // Suspension/Deletion cascade: أي حساب أنشأه هذا المستخدم يُوقف/يُحذف معه.
  // -------------------------------------------------------------------------
  const handleToggleUserWithCascade = (target: User) => {
    const descendants = getCreatedDescendants(target.id);
    if (descendants.length === 0) {
      toggleUserActive(target.id);
      return;
    }
    if (target.is_active) {
      const ok = window.confirm(
        `هذا الحساب أنشأ ${descendants.length} حساب آخر.\n` +
          'إيقاف هذا الحساب سيوقف تلقائياً كل الحسابات التي أنشأها منعاً لتجاوز العقوبة.\n\n' +
          'هل تريد المتابعة؟'
      );
      if (!ok) return;
      toggleUserActive(target.id, true);
      return;
    }
    const withCascade = window.confirm(
      `هذا الحساب أنشأ ${descendants.length} حساب.\n\n` +
        'موافق = تفعيل الحساب وكل من أنشأهم.\nإلغاء = تفعيل هذا الحساب فقط.'
    );
    toggleUserActive(target.id, withCascade);
  };

  const handleDeleteUserWithCascade = (target: User) => {
    const descendants = getCreatedDescendants(target.id);
    const message =
      descendants.length > 0
        ? `سيتم حذف الحساب "${target.real_name}" نهائياً مع ${descendants.length} حساب أنشأها.\nهل أنت متأكد؟`
        : `هل أنت متأكد من حذف حساب "${target.real_name}" نهائياً؟`;
    if (!window.confirm(message)) return;
    deleteUser(target.id, descendants.length > 0);
  };

  // -------------------------------------------------------------------------
  // تصدير نسخة احتياطية كاملة (Excel / ZIP + Full Database Backup)
  // -------------------------------------------------------------------------
  const [backupBusy, setBackupBusy] = useState(false);
  const [dbBackupBusy, setDbBackupBusy] = useState(false);

  const handleExportFullBackup = async () => {
    setBackupBusy(true);
    try {
      await exportFullBackupZip();
    } finally {
      setBackupBusy(false);
    }
  };

  const handleDownloadDatabaseBackup = async () => {
    if (dbBackupBusy) return;
    setDbBackupBusy(true);
    try {
      const { blob, filename, format } = await api.downloadDatabaseBackup();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      const sizeKb = Math.max(1, Math.round(blob.size / 1024));
      const formatLabel = format === 'pg-custom-dump' ? 'PostgreSQL Dump' : 'Django JSON GZip';
      addFlashMessage(
        `تم تحميل النسخة الاحتياطية الكاملة لقاعدة البيانات بنجاح (${filename} • ${toLatinDigits(sizeKb)} KB • ${formatLabel})`,
        'success'
      );
    } catch (err: any) {
      addFlashMessage(
        err?.message || 'تعذر تحميل النسخة الاحتياطية لقاعدة البيانات.',
        'danger'
      );
    } finally {
      setDbBackupBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // تصفير بيانات المصنع الانتقائي (sudo فقط)
  // -------------------------------------------------------------------------
  const isSudo =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);

  const FACTORY_RESET_OPTIONS: { key: string; label: string; hint: string }[] = [
    {
      key: 'production',
      label: 'خط الإنتاج والموديلات',
      hint: 'الموديلات، القص، الفرز، المطابع، المكن، التشطيب، الأسمبلي، التعبئة، ومتطلبات التعبئة'
    },
    {
      key: 'fabric',
      label: 'مخزن القماش',
      hint: 'أصناف القماش وألوانه وحركات الوارد/الصادر'
    },
    {
      key: 'accessories',
      label: 'مخزن الإكسسوارات',
      hint: 'التصنيفات والأصناف والحركات'
    },
    {
      key: 'packaging_materials',
      label: 'خامات التشغيل والتعبئة',
      hint: 'الفئات والمقاسات والحركات'
    },
    {
      key: 'purchase_requests',
      label: 'طلبات الشراء والمشتريات',
      hint: 'طلبات الشراء المعلقة وسجل المشتريات السابقة'
    },
    {
      key: 'suppliers_workshops',
      label: 'الموردون والورش',
      hint: 'كل الموردين والورش المسجلة'
    },
    {
      key: 'hr',
      label: 'الموارد البشرية',
      hint: 'الوظائف، الموظفون، الحضور، الجزاءات، السُلف، وإعدادات الحضور'
    },
    {
      key: 'users_roles',
      label: 'المستخدمون والأدوار',
      hint: 'كل الحسابات والأدوار مع الإبقاء على حساب sudo فقط'
    },
    {
      key: 'audit_logs',
      label: 'سجل التدقيق والرسائل',
      hint: 'سجل المراقبة والرسائل الداخلية'
    }
  ];

  const [resetSections, setResetSections] = useState<string[]>([]);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetSummary, setResetSummary] = useState<Record<string, number> | null>(null);

  const toggleResetSection = (key: string) => {
    setResetSections((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };

  const handleFactoryReset = async () => {
    if (!isSudo) return;
    if (resetSections.length === 0) {
      addFlashMessage('اختر قسماً واحداً على الأقل للتصفير', 'warning');
      return;
    }
    if (resetConfirmText.trim() !== 'تأكيد') {
      addFlashMessage('اكتب «تأكيد» في خانة التأكيد للمتابعة', 'warning');
      return;
    }
    const ok = window.confirm(
      'تحذير: سيتم حذف البيانات المحددة نهائياً ولا يمكن استرجاعها إلا من نسخة احتياطية.\n\nهل أنت متأكد من تنفيذ التصفير؟'
    );
    if (!ok) return;

    setResetBusy(true);
    setResetSummary(null);
    try {
      const result = await api.factoryReset(resetSections, resetConfirmText.trim());
      setResetSummary(result.summary);
      setResetSections([]);
      setResetConfirmText('');
      addFlashMessage(`تم تصفير البيانات بنجاح (${result.total} سجل)`, 'success');
      result.notes?.forEach((note) => addFlashMessage(note, 'info'));
      await refreshState();
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تنفيذ عملية التصفير', 'danger');
    } finally {
      setResetBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // Dual-Mode Settings Render:
  // 1) card_hub + hubView === 'hub'  -> Settings Card Hub Overview Grid
  // 2) card_hub + hubView === 'section' -> Compact Breadcrumb & Quick Switcher Bar + Sub-Section
  // 3) sidebar_swap -> Clean 100% Content Area (with mobile single-line switcher on < lg)
  // -------------------------------------------------------------------------
  const showCardHubGrid = effectiveMode === 'card_hub' && hubView === 'hub';

  return (
    <div className="space-y-5 animate-in fade-in duration-200 min-w-0">
      {/* Mode A: Card Hub Overview Grid */}
      {showCardHubGrid ? (
        <div className="space-y-6">
          {/* Hub Header + Instant Search Filter */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-5 sm:p-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-12 h-12 rounded-2xl bg-indigo-600 dark:bg-[#28292c] border border-indigo-600 dark:border-[#3c4043] text-white dark:text-[#8ab4f8] flex items-center justify-center shadow-xs shrink-0">
                  <Settings className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight truncate">
                    إعدادات النظام والإدارة
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                    اختر قسم الإعدادات المطلوب من الشبكة المنظمة أدناه ({toLatinDigits(authorizedFlat.length)} قسم متاح)
                  </p>
                </div>
              </div>

              {/* Instant Settings Search Filter */}
              <div className="relative w-full md:w-80 shrink-0">
                <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={hubSearchQuery}
                  onChange={(e) => setHubSearchQuery(toLatinDigits(e.target.value))}
                  placeholder="ابحث في الإعدادات... مثال: صلاحيات، خامات، ورش، إشعارات..."
                  className="w-full ps-10 pe-9 py-2.5 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] focus:bg-white dark:focus:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 dark:focus:border-[#8ab4f8] transition"
                />
                {hubSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setHubSearchQuery('')}
                    aria-label="مسح البحث"
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:text-[#9aa0a6] dark:hover:text-[#e3e3e3] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 3 Categorized Card Grids */}
          {filteredHubGroups.length === 0 ? (
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-10 text-center space-y-2.5">
              <Search className="w-9 h-9 text-slate-300 dark:text-[#9aa0a6] mx-auto" />
              <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
                لا توجد أقسام إعدادات مطابقة لبحثك
              </p>
              <button
                type="button"
                onClick={() => setHubSearchQuery('')}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer"
              >
                عرض جميع أقسام الإعدادات
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              {filteredHubGroups.map((group) => (
                <section key={group.id} className="space-y-3">
                  <div className="flex items-center gap-2 px-1">
                    <span className="w-1.5 h-5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8] shrink-0" />
                    <h3 className="text-sm sm:text-base font-black text-slate-800 dark:text-[#e3e3e3]">
                      {group.title}
                    </h3>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-600 dark:text-[#9aa0a6] text-[10px] font-mono font-bold tabular-nums">
                      {toLatinDigits(group.items.length)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const showBadge =
                        typeof item.badgeCount === 'number' &&
                        (item.badgeCount > 0 || item.id === 'accessory_groups');
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleOpenSettingsSection(item.id)}
                          className="group text-start bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-[#8ab4f8] rounded-2xl p-4 shadow-sm hover:shadow-md transition flex items-start gap-3.5 cursor-pointer"
                        >
                          <div
                            className={`w-11 h-11 rounded-xl ${item.iconBg} border border-slate-200/60 dark:border-[#3c4043] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform`}
                          >
                            <Icon className={`w-5 h-5 ${item.iconColor}`} />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] group-hover:text-indigo-600 dark:group-hover:text-[#8ab4f8] truncate transition-colors">
                                {item.label}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {showBadge && (
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-black ${
                                      item.badgeTone === 'danger'
                                        ? 'bg-rose-600 text-white shadow-2xs'
                                        : item.badgeTone === 'amber'
                                        ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                        : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043]'
                                    }`}
                                  >
                                    {item.badgeLabel
                                      ? `${toLatinDigits(item.badgeCount!)} ${item.badgeLabel}`
                                      : toLatinDigits(item.badgeCount!)}
                                  </span>
                                )}
                                <ChevronLeft className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] group-hover:text-indigo-600 dark:group-hover:text-[#8ab4f8] group-hover:-translate-x-0.5 transition-all" />
                              </div>
                            </div>
                            <p className="text-xs font-medium text-slate-500 dark:text-[#9aa0a6] line-clamp-1">
                              {item.description}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Mode B: Focused Sub-Section Navigation Chrome */}
          {effectiveMode === 'card_hub' ? (
            /* Card Hub Focused Sub-Section Sticky Breadcrumb & Quick Switcher Bar */
            <div className="sticky top-2 z-20 bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs border border-slate-200 dark:border-[#3c4043] rounded-2xl px-3.5 py-2.5 shadow-sm flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => onChangeHubView('hub')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-[#8ab4f8] border border-slate-200/80 dark:border-[#3c4043] text-xs font-black transition cursor-pointer shrink-0"
                >
                  <Settings className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8]" />
                  <span>لوحة الإعدادات</span>
                </button>
                <span className="text-slate-300 dark:text-[#3c4043] font-black select-none">/</span>
                <SettingsSectionSwitcher
                  groups={authorizedGroups}
                  activeTab={resolvedActiveTab}
                  onSelect={(tabId) => handleOpenSettingsSection(tabId)}
                />
              </div>

              <button
                type="button"
                onClick={() => onChangeHubView('hub')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5] hover:text-indigo-600 dark:hover:text-[#8ab4f8] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer shrink-0"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>كل الإعدادات</span>
              </button>
            </div>
          ) : (
            /* Contextual Sidebar Swap Mobile-Only (< lg) Compact Single-Line Switcher */
            <div className="lg:hidden sticky top-[58px] z-20 bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs border border-slate-200 dark:border-[#3c4043] rounded-2xl px-3 py-2 shadow-sm flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <SettingsSectionSwitcher
                  groups={authorizedGroups}
                  activeTab={resolvedActiveTab}
                  onSelect={(tabId) => onSelectTab(tabId)}
                  compact
                />
              </div>
              <button
                type="button"
                onClick={onExitSettings}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-black transition cursor-pointer shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>رجوع</span>
              </button>
            </div>
          )}

          {/* Personal Notifications & Sound Center (Visible to all logged-in users & Sudo) */}
          {resolvedActiveTab === 'notifications_sound' && <NotificationSoundSettingsPanel />}

          {/* Tab: Accessory Groups & Quick Favorites (Dedicated Tab) */}
          {resolvedActiveTab === 'accessory_groups' && hasGlobalSettingsPerm && (
            <AccessoryGroupsManager open mode="inline" onClose={() => {}} />
          )}

          {/* Tab 1: Roles Management */}
          {resolvedActiveTab === 'roles' && hasRolesPerm && <RoleManagementSection />}

          {/* Tab: Audit Logs (سجل التدقيق) */}
          {resolvedActiveTab === 'logs' && hasAuditLogsPerm && (
            <AuditLogsView
              onBack={() =>
                effectiveMode === 'card_hub' ? onChangeHubView('hub') : onExitSettings()
              }
            />
          )}

          {/* Tab: Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات) */}
          {resolvedActiveTab === 'material_anomalies' && hasMaterialAnomalyPerm && (
        <MaterialAnomalyMonitorView
          onOpenModelCutting={onOpenModelCutting}
          onOpenModelDetails={onOpenModelDetails}
        />
      )}

      {/* Tab 2: Global Site Settings & General Tools */}
      {resolvedActiveTab === 'global_settings' && hasGlobalSettingsPerm && (
        <div className="space-y-6">
          {/* Section 0: Unified White-Label Factory Branding (Main Factory + Dual Light/Dark Logo + Nested Sub-Brands) */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs p-4 sm:p-6 space-y-6">
            {/* Section A: Main Factory Identity */}
            <form onSubmit={handleSaveWhiteLabelBranding} className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 shrink-0">
                    <Factory className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                      هوية المصنع (White-Label Branding)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                      المصنع الأساسي — يظهر في الموقع والهيدر والفوتر وشاشة الدخول، وكافتراضي في جميع المطبوعات والفواتير.
                    </p>
                  </div>
                </div>

                {canEditHeaderSettings() ? (
                  <button
                    type="submit"
                    disabled={wlSaving || Boolean(wlUploadingVariant) || Boolean(wlRemovingVariant)}
                    className="w-full sm:w-auto justify-center px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-sm transition flex items-center gap-2 cursor-pointer shrink-0"
                  >
                    {wlSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{wlSaving ? 'جارٍ الحفظ...' : 'حفظ هوية المصنع'}</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[11px] font-bold shrink-0">
                    <Lock className="w-3.5 h-3.5" />
                    للعرض فقط
                  </span>
                )}
              </div>

              {/* Section A Fields: Name, Subtitle, Phone, Address, Footer Title, Copyright */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    اسم المصنع / النظام *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlCompanyName}
                    onChange={(e) => setWlCompanyName(e.target.value)}
                    placeholder="مثال: مصنع النور للملابس الجاهزة"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    الوصف المختصر
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlCompanySubtitle}
                    onChange={(e) => setWlCompanySubtitle(e.target.value)}
                    placeholder="مثال: إدارة خطوط الإنتاج والجودة"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400 dark:text-[#8e918f]" />
                    <span>رقم الهاتف (في المطبوعات والفواتير)</span>
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    maxLength={60}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlCompanyPhone}
                    onChange={(e) => setWlCompanyPhone(toLatinDigits(e.target.value))}
                    placeholder="01001234567"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-start text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 dark:text-[#8e918f]" />
                    <span>العنوان (في المطبوعات والفواتير)</span>
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlCompanyAddress}
                    onChange={(e) => setWlCompanyAddress(e.target.value)}
                    placeholder="العاشر من رمضان - المنطقة الصناعية"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    النص التعريفي في الفوتر
                  </label>
                  <input
                    type="text"
                    maxLength={255}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlFooterTitle}
                    onChange={(e) => setWlFooterTitle(e.target.value)}
                    placeholder="نظام إدارة المصنع المتكامل - مصانع الملابس الجاهزة"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    جملة حقوق الملكية في الفوتر
                  </label>
                  <input
                    type="text"
                    maxLength={255}
                    disabled={!canEditHeaderSettings() || wlSaving}
                    value={wlCopyrightText}
                    onChange={(e) => setWlCopyrightText(e.target.value)}
                    placeholder={`تم التطوير لدعم دورة الإنتاج الشاملة © ${new Date().getFullYear()}`}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden disabled:opacity-60"
                  />
                </div>
              </div>

              {/* Dual Light / Dark Logo Upload Cards Side-by-Side */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                    رفع اللوجو (فاتح / داكن)
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5]">
                    إذا رفعت شعاراً واحداً فقط سيتم استخدامه تلقائياً في الوضعين
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Light Mode & Print Logo Card */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className="w-16 h-16 rounded-xl border border-slate-200 flex items-center justify-center overflow-hidden p-1.5 shrink-0"
                        style={{ backgroundColor: '#ffffff', color: '#0f172a' }}
                      >
                        {branding.company_logo_light_url ? (
                          <img
                            src={branding.company_logo_light_url}
                            alt={`${wlCompanyName} (فاتح)`}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Factory className="w-7 h-7 text-indigo-600" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                          <Sun className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          <span>لوجو الوضع الفاتح والمطبوعات</span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-[#c4c7c5] mt-1 leading-relaxed">
                          يظهر في الوضع النهاري ودائماً على أوراق الطباعة A4 والفواتير (خلفية بيضاء).
                        </p>
                      </div>
                    </div>

                    {canEditHeaderSettings() && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label
                          className={`flex-1 justify-center px-3 py-2 rounded-xl text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 transition ${
                            wlUploadingVariant === 'light'
                              ? 'bg-slate-400 dark:bg-[#3c4043] cursor-wait'
                              : 'bg-indigo-600 hover:bg-indigo-700'
                          }`}
                        >
                          {wlUploadingVariant === 'light' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          <span>{wlUploadingVariant === 'light' ? 'جارٍ الرفع...' : 'رفع لوجو فاتح'}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            onChange={handleUploadWhiteLabelLogo('light')}
                            disabled={Boolean(wlUploadingVariant) || Boolean(wlRemovingVariant)}
                            className="hidden"
                          />
                        </label>

                        {hasExplicitLightLogo && (
                          <button
                            type="button"
                            onClick={() => handleRemoveWhiteLabelLogo('light')}
                            disabled={Boolean(wlUploadingVariant) || Boolean(wlRemovingVariant)}
                            className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                            title="إزالة شعار الوضع الفاتح"
                          >
                            {wlRemovingVariant === 'light' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ImageOff className="w-3.5 h-3.5" />
                            )}
                            <span>إزالة</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Dark Mode Logo Card (Optional) */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className="w-16 h-16 rounded-xl border flex items-center justify-center overflow-hidden p-1.5 shrink-0"
                        style={{
                          backgroundColor: '#1e1f20',
                          borderColor: '#3c4043',
                          color: '#e3e3e3'
                        }}
                      >
                        {branding.company_logo_dark_url ? (
                          <img
                            src={branding.company_logo_dark_url}
                            alt={`${wlCompanyName} (داكن)`}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Factory className="w-7 h-7" style={{ color: '#8ab4f8' }} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                          <Moon className="w-3.5 h-3.5 text-indigo-500 dark:text-[#8ab4f8] shrink-0" />
                          <span>لوجو الوضع الداكن (اختياري)</span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-[#c4c7c5] mt-1 leading-relaxed">
                          إذا رفعت شعاراً واحداً فقط سيتم استخدامه تلقائياً في الوضعين.
                        </p>
                      </div>
                    </div>

                    {canEditHeaderSettings() && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label
                          className={`flex-1 justify-center px-3 py-2 rounded-xl text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 transition ${
                            wlUploadingVariant === 'dark'
                              ? 'bg-slate-400 dark:bg-[#3c4043] cursor-wait'
                              : 'bg-indigo-600 hover:bg-indigo-700'
                          }`}
                        >
                          {wlUploadingVariant === 'dark' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          <span>{wlUploadingVariant === 'dark' ? 'جارٍ الرفع...' : 'رفع لوجو داكن'}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            onChange={handleUploadWhiteLabelLogo('dark')}
                            disabled={Boolean(wlUploadingVariant) || Boolean(wlRemovingVariant)}
                            className="hidden"
                          />
                        </label>

                        {hasExplicitDarkLogo && (
                          <button
                            type="button"
                            onClick={() => handleRemoveWhiteLabelLogo('dark')}
                            disabled={Boolean(wlUploadingVariant) || Boolean(wlRemovingVariant)}
                            className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                            title="إزالة شعار الوضع الداكن"
                          >
                            {wlRemovingVariant === 'dark' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ImageOff className="w-3.5 h-3.5" />
                            )}
                            <span>إزالة</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {wlLogoError && (
                  <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                    {wlLogoError}
                  </p>
                )}
              </div>
            </form>

            {/* Section B: Nested Sub-Brands inside Unified White-Label Area */}
            <FactoryBrandsSection embedded />
          </div>

          {/* Section 1: Backups (Excel ZIP + Full Restorable Database Snapshot side-by-side) */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs p-5 space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 shrink-0">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                  النسخ الاحتياطية (Backups)
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                  احتفظ بنسخة Excel للمراجعة السريعة أو حمّل لقطة كاملة وقابلة للاسترجاع لجميع جداول قاعدة البيانات بضغطة واحدة.
                </p>
              </div>
            </div>

            <div className={`grid gap-4 ${isSudo || canManagePermissions() ? 'md:grid-cols-2' : 'grid-cols-1'}`}>
              {/* Existing Excel / ZIP Backup */}
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-emerald-200/80 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      نسخة احتياطية كاملة (Excel / ZIP)
                    </h4>
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] leading-relaxed mt-1">
                      تنزيل حزمة ZIP تضم كل الأقسام المتاحة لك كملفات CSV تُفتح في Excel. أعمدة الأسعار والرواتب تُخفى تلقائياً بحسب صلاحياتك.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleExportFullBackup}
                  disabled={backupBusy}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#333539] text-xs font-black shadow-2xs transition disabled:opacity-60 cursor-pointer"
                >
                  {backupBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4" />
                  )}
                  <span>{backupBusy ? 'جارٍ تجهيز النسخة...' : '📊 تصدير نسخة احتياطية كاملة (Excel)'}</span>
                </button>
              </div>

              {/* New Full Database Backup Download (Sudo / Full Admin only) */}
              {(isSudo || canManagePermissions()) && (
                <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-indigo-200/90 dark:border-[#8ab4f8]/30 p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <div className="p-2 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] shrink-0">
                      <Database className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                        نسخة احتياطية كاملة لقاعدة البيانات (Database Backup)
                      </h4>
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] leading-relaxed mt-1">
                        تنزيل لقطة كاملة وقابلة للاسترجاع لـ 100% من جداول قاعدة البيانات (PostgreSQL Dump أو Django GZip Snapshot) وتسجيل العملية تلقائياً في سجل التدقيق.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadDatabaseBackup}
                    disabled={dbBackupBusy}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition disabled:opacity-60 cursor-pointer"
                  >
                    {dbBackupBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    <span>
                      {dbBackupBusy
                        ? 'جارٍ إنشاء وتحميل نسخة الداتابيز...'
                        : 'تحميل نسخة كاملة للداتابيز (Database Backup)'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>

        {/* Section 2: Default Message & Sewing Instructions Templates (Clean Dedicated Card) */}
        <form onSubmit={handleSaveMessageTemplates} className="space-y-6">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-4 sm:p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                    قوالب النصوص والتعليمات الافتراضية
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#c4c7c5]">
                    تحكم في قوالب رسائل الواتساب للموردين، تعليمات طباعة أوامر المكن للورش، والرسائل الداخلية الجاهزة.
                  </p>
                </div>
              </div>

              {canEditMessageTemplates() ? (
                <button
                  type="submit"
                  className="w-full sm:w-auto justify-center px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-sm transition flex items-center gap-2 cursor-pointer shrink-0"
                >
                  <Save className="w-4 h-4" />
                  <span>حفظ القوالب والتعليمات</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[11px] font-bold shrink-0">
                  <Lock className="w-3.5 h-3.5" />
                  للعرض فقط (يتطلب صلاحية تعديل الرسائل)
                </span>
              )}
            </div>

            <div className="space-y-5">

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* WhatsApp Supplier Message Template */}
                <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] flex items-center gap-1.5">
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>نص رسالة الواتساب الجاهزة للموردين:</span>
                    </label>
                    {canEditMessageTemplates() && (
                      <button
                        type="button"
                        onClick={() =>
                          setWhatsappTemplate(
                            'السلام عليكم ورحمة الله، مطلوب طلبية توريد عاجلة لمصنعنا:\n- الصنف / الخامة: {item_name}\n- الكود / اللون: {code}\n- الكمية المطلوبة: {quantity} {unit}\n- الرصيد الحالي بالمخزن: {available} {unit}\nبرجاء التأكيد وتحديد موعد الشحن. شكراً لكم.'
                          )
                        }
                        className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] hover:text-emerald-700 dark:hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>استعادة الافتراضي</span>
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={5}
                    disabled={!canEditMessageTemplates()}
                    value={whatsappTemplate}
                    onChange={(e) => setWhatsappTemplate(e.target.value)}
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold leading-relaxed focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] leading-normal">
                    المتغيرات المتاحة للاستبدال التلقائي:{' '}
                    <code className="bg-slate-100 dark:bg-[#28292c] px-1 rounded text-emerald-800 dark:text-emerald-300">{'{item_name}'}</code> اسم الخامة/الإكسسوار،{' '}
                    <code className="bg-slate-100 dark:bg-[#28292c] px-1 rounded text-emerald-800 dark:text-emerald-300">{'{code}'}</code> الكود/اللون،{' '}
                    <code className="bg-slate-100 dark:bg-[#28292c] px-1 rounded text-emerald-800 dark:text-emerald-300">{'{quantity}'}</code> الكمية المطلوبة،{' '}
                    <code className="bg-slate-100 dark:bg-[#28292c] px-1 rounded text-emerald-800 dark:text-emerald-300">{'{unit}'}</code> الوحدة،{' '}
                    <code className="bg-slate-100 dark:bg-[#28292c] px-1 rounded text-emerald-800 dark:text-emerald-300">{'{available}'}</code> الرصيد المتاح.
                  </p>
                </div>

                {/* Default Sewing Print Instructions */}
                <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>النص الافتراضي لتعليمات وملاحظات طباعة المكن (للورش):</span>
                    </label>
                    {canEditMessageTemplates() && (
                      <button
                        type="button"
                        onClick={() =>
                          setSewingInstructions(
                            'تم التأكد من أعداد الإكسسوارات ومطابقتها للمواصفات الفنية وعينة الاعتماد قبل التسليم للورشة.\nيرجى الالتزام التام بمقاسات القص والتشطيب النظيف وموعد الاستلام المتوقع.'
                          )
                        }
                        className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>استعادة الافتراضي</span>
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={5}
                    disabled={!canEditMessageTemplates()}
                    value={sewingInstructions}
                    onChange={(e) => setSewingInstructions(e.target.value)}
                    placeholder="مثال: تم التأكد من أعداد الإكسسوارات ومطابقتها للمواصفات الفنية..."
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold leading-relaxed focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] leading-normal">
                    يظهر هذا النص تلقائياً في القسم السفلي للتعليمات والملاحظات في صفحة <strong>طباعة المكن</strong> التي تذهب للورش، مع إمكانية تعديله قبل الطباعة.
                  </p>
                </div>
              </div>

              {/* Ready-made Internal Message Templates */}
              <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-3">
                <label className="block text-xs font-black text-slate-900 dark:text-[#e3e3e3] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>قوالب الرسائل الداخلية الجاهزة (تظهر كأزرار سريعة في نافذة المراسلات الداخلية):</span>
                </label>

                {canEditMessageTemplates() && (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="text"
                      value={newInternalTemplate}
                      onChange={(e) => setNewInternalTemplate(e.target.value)}
                      placeholder="أضف نص رسالة جاهزة جديدة..."
                      className="flex-1 min-w-0 w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    />
                    <button
                      type="button"
                      onClick={handleAddInternalTemplate}
                      className="w-full sm:w-auto px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer shrink-0"
                    >
                      + إضافة قالب
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {internalTemplates.map((tpl, idx) => (
                    <div
                      key={idx}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] text-xs font-semibold text-slate-700 dark:text-[#e3e3e3]"
                    >
                      <span>{tpl}</span>
                      {canEditMessageTemplates() && (
                        <button
                          type="button"
                          onClick={() => handleRemoveInternalTemplate(idx)}
                          className="text-rose-500 hover:text-rose-700 dark:hover:text-rose-300 font-bold cursor-pointer"
                          title="حذف القالب"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </form>
        <CustomIconsManagerSection />

        {/* Advanced Admin Maintenance Tools (Sudo Factory Reset — Deleted-Models Recovery moved to Material Anomaly Monitor tab) */}
        {isSudo && (
          <div className="grid gap-4">
            {/* Selective factory reset — sudo only */}
            {isSudo && (
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-rose-200 dark:border-rose-800/60 shadow-xs p-5 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400">
                    <RotateCcw className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">تصفير بيانات المصنع (Sudo فقط)</h3>
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] leading-relaxed mt-1">
                      حذف نهائي وانتقائي للبيانات المحددة داخل معاملة واحدة. لا يمكن التراجع — خذ نسخة
                      احتياطية أولاً.
                    </p>
                  </div>
                </div>

                <div className="space-y-2 max-h-64 overflow-y-auto pe-1">
                  <label className="flex items-center gap-2 text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={resetSections.length === FACTORY_RESET_OPTIONS.length}
                      onChange={(e) =>
                        setResetSections(
                          e.target.checked ? FACTORY_RESET_OPTIONS.map((option) => option.key) : []
                        )
                      }
                      className="w-3.5 h-3.5 accent-rose-600"
                    />
                    تحديد الكل ({toLatinDigits(FACTORY_RESET_OPTIONS.length)} أقسام)
                  </label>
                  {FACTORY_RESET_OPTIONS.map((option) => (
                    <label
                      key={option.key}
                      className="flex items-start gap-2 rounded-xl border border-slate-200 dark:border-[#3c4043] p-2.5 hover:bg-slate-50 dark:hover:bg-[#28292c] transition cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={resetSections.includes(option.key)}
                        onChange={() => toggleResetSection(option.key)}
                        className="mt-0.5 w-3.5 h-3.5 accent-rose-600"
                      />
                      <span>
                        <span className="block text-[11px] font-black text-slate-800 dark:text-[#e3e3e3]">{option.label}</span>
                        <span className="block text-[10px] font-semibold text-slate-500 dark:text-[#c4c7c5]">{option.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>

                <div>
                  <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                    للتأكيد اكتب كلمة «تأكيد»
                  </label>
                  <input
                    type="text"
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    placeholder="تأكيد"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/40 text-xs font-black text-rose-800 dark:text-rose-300 focus:ring-2 focus:ring-rose-200 dark:focus:ring-rose-900/40 focus:outline-hidden"
                  />
                </div>

                {resetSummary && (
                  <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-1">
                    <p className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">نتيجة آخر تصفير:</p>
                    {Object.entries(resetSummary).map(([label, count]) => (
                      <p
                        key={label}
                        className="text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5] flex items-center justify-between gap-2"
                      >
                        <span>{label}</span>
                        <span className="font-black text-slate-900 dark:text-[#e3e3e3]">{toLatinDigits(count)}</span>
                      </p>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleFactoryReset}
                  disabled={
                    resetBusy || resetSections.length === 0 || resetConfirmText.trim() !== 'تأكيد'
                  }
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-md transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Lock className="w-4 h-4" />
                  <span>{resetBusy ? 'جارٍ التنفيذ...' : '🗑️ تنفيذ التصفير المحدد'}</span>
                </button>
              </div>
            )}
          </div>
        )}
        </div>
      )}

      {/* Tab 3: Users Management */}
      {resolvedActiveTab === 'users' && hasUsersPerm && (
        <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>إدارة حسابات الموظفين والصلاحيات</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                إنشاء وتعديل حسابات العاملين وتعيين الأدوار وتخصيص أي صلاحية لأي مستخدم
              </p>
            </div>

            {hasRolesPerm && (
              <button
                onClick={() => handleOpenSettingsSection('roles')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 font-bold text-xs border border-indigo-200 dark:border-indigo-800/60 transition cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>إدارة الصلاحيات الديناميكية →</span>
              </button>
            )}
          </div>

          {/* Add User Form */}
          <form
            onSubmit={handleAddUser}
            className="bg-slate-50 dark:bg-[#28292c]/80 p-5 rounded-2xl border border-slate-200/80 dark:border-[#3c4043] space-y-4"
          >
            <h4 className="text-xs font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>إضافة مستخدم جديد</span>
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">اسم الموظف</label>
                <input
                  type="text"
                  required
                  value={realName}
                  onChange={(e) => setRealName(e.target.value)}
                  placeholder="مثال: يوسف حسام"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">اسم المستخدم</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Username"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">كلمة المرور</label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  الدور والصلاحية المخصصة
                </label>
                <select
                  value={selectedRoleId}
                  onChange={(e) => setSelectedRoleId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                >
                  {assignableRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              {currentUserRank !== 3 && rankOptions.length > 1 && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    نطاق الرؤية والتحكم
                  </label>
                  <select
                    value={newUserRank}
                    onChange={(e) => setNewUserRank(Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                  >
                    {rankOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={isCreatingUser}
                className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isCreatingUser ? 'جارٍ الإنشاء...' : 'إنشاء حساب الموظف'}
              </button>
            </div>
          </form>

          {/* Users Table */}
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043] text-center">
                <tr>
                  <th className="px-4 py-3 text-start">الاسم</th>
                  <th className="px-4 py-3">اسم المستخدم</th>
                  <th className="px-4 py-3">الدور / الصلاحية</th>
                  {currentUserRank !== 3 && <th className="px-4 py-3">نطاق الرؤية</th>}
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70 text-center">
                {visibleUsers.length > 0 ? (
                  visibleUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80">
                      <td className="px-4 py-3.5 font-bold text-slate-900 dark:text-[#e3e3e3] text-start flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 font-bold flex items-center justify-center text-xs">
                          {u.real_name ? u.real_name[0] : 'U'}
                        </div>
                        <div className="text-start">
                          <span>{u.real_name}</span>
                          {u.created_by_name && (
                            <span className="block text-[9px] font-semibold text-slate-400">
                              أُنشئ بواسطة: {u.created_by_name}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-slate-500 dark:text-[#9aa0a6] font-mono">@{u.username}</td>

                      <td className="px-4 py-3.5">
                        <span className="px-3 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] font-bold text-xs border border-slate-200 dark:border-[#3c4043]">
                          {u.role}
                        </span>
                      </td>

                      {currentUserRank !== 3 && (
                        <td className="px-4 py-3.5">
                          <span className="px-2.5 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 font-bold border border-purple-200 dark:border-purple-800/60">
                            {rankLabelFor(Number(u.rank_level ?? 3)) || u.rank_label || ''}
                          </span>
                        </td>
                      )}

                      <td className="px-4 py-3.5">
                        {u.is_active ? (
                          <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 font-bold">
                            نشط
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 font-bold">
                            موقوف
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5">
                        {u.id === currentUser?.id ? (
                          <span className="text-[11px] font-black text-slate-400">حسابك</span>
                        ) : (
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handleToggleUserWithCascade(u)}
                              className={`px-3 py-1 rounded-full text-xs font-bold transition border cursor-pointer ${
                                u.is_active
                                  ? 'border-rose-300 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50'
                                  : 'border-emerald-300 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                              }`}
                            >
                              {u.is_active ? 'إيقاف' : 'تفعيل'}
                            </button>

                            <button
                              onClick={() => setSelectedUserForModal(u)}
                              className="px-3.5 py-1 rounded-full border border-blue-200 dark:border-blue-800/60 bg-blue-50/70 dark:bg-blue-950/40 hover:bg-blue-600 hover:text-white text-blue-700 dark:text-blue-300 font-bold text-xs transition flex items-center gap-1 cursor-pointer"
                            >
                              <Shield className="w-3.5 h-3.5" />
                              <span>تخصيص الصلاحيات</span>
                            </button>

                            <button
                              onClick={() => handleDeleteUserWithCascade(u)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                              title="حذف حساب الموظف"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={currentUserRank !== 3 ? 6 : 5}
                      className="py-8 text-center text-slate-400"
                    >
                      لا يوجد موظفون مسجلون حالياً. يمكنك إضافة موظف جديد من النموذج أعلاه.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: Sizes & Suppliers (With Edit & Delete buttons connected to Backend) */}
      {resolvedActiveTab === 'sizes_suppliers' && hasSizesOrSuppliersPerm && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* 1. Size Categories Definition */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-base font-extrabold text-blue-600 dark:text-blue-400 mb-4 flex items-center gap-2">
                <Ruler className="w-5 h-5" />
                <span>📏 تعريف فئات المقاسات</span>
              </h3>

              {canManageSizes() && (
                <form
                  onSubmit={handleAddSize}
                  className="space-y-3 mb-6 bg-slate-50 dark:bg-[#28292c]/80 p-4 rounded-2xl border border-slate-200/60 dark:border-[#3c4043]"
                >
                  <div>
                    <input
                      type="text"
                      required
                      value={sizeName}
                      onChange={(e) => setSizeName(e.target.value)}
                      placeholder="اسم الفئة (مثال: بيبي، وسط، شبابي، رجالي)"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      required
                      value={sizeValues}
                      onChange={(e) => setSizeValues(e.target.value)}
                      placeholder="المقاسات (مثال: 2, 3, 4, 5 أو S, M, L, XL)"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-xs cursor-pointer"
                  >
                    إضافة الفئة
                  </button>
                </form>
              )}

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                <table className="w-full text-xs text-center">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-4 py-2.5 text-start">الفئة</th>
                      <th className="px-4 py-2.5">المقاسات الداخلية</th>
                      {canManageSizes() && <th className="px-4 py-2.5">إجراءات</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {sizeDefs.map((s) => {
                      const isEditing = editingSizeId === s.id;
                      return (
                        <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                          <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-[#e3e3e3] text-start">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSizeName}
                                onChange={(e) => setEditSizeName(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800/60 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                              />
                            ) : (
                              s.name
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSizeValues}
                                onChange={(e) => setEditSizeValues(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800/60 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                              />
                            ) : (
                              <div className="flex items-center justify-center gap-1 flex-wrap">
                                {s.values.split(',').map((val, idx) => (
                                  <span
                                    key={idx}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] font-bold text-[11px]"
                                  >
                                    {val.trim()}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          {canManageSizes() && (
                            <td className="px-4 py-3">
                              <div className="flex items-center justify-center gap-1.5">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleSaveEditSize(s.id)}
                                      className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition cursor-pointer"
                                      title="حفظ"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingSizeId(null)}
                                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438] transition cursor-pointer"
                                      title="إلغاء"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditSize(s.id, s.name, s.values)}
                                      className="p-1.5 rounded-lg text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                                      title="تعديل المقاس"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (window.confirm(`هل أنت متأكد من حذف فئة المقاسات "${s.name}"؟`)) {
                                          deleteSizeDef(s.id);
                                        }
                                      }}
                                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                      title="حذف المقاس"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* 2. Suppliers Management */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 mb-4 flex items-center gap-2">
                <Building2 className="w-5 h-5" />
                <span>🏢 الموردين وشركات الغزل والإكسسوار</span>
              </h3>

              {canManageSuppliers() && (
                <form
                  onSubmit={handleAddSupplier}
                  className="space-y-3 mb-6 bg-slate-50 dark:bg-[#28292c]/80 p-4 rounded-2xl border border-slate-200/60 dark:border-[#3c4043]"
                >
                  <div>
                    <input
                      type="text"
                      required
                      value={supName}
                      onChange={(e) => setSupName(e.target.value)}
                      placeholder="اسم المورد أو شركة الغزل أو مستودع الإكسسوار"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={supPhone}
                      onChange={(e) => setSupPhone(e.target.value)}
                      placeholder="رقم الهاتف للتواصل أو الواتساب"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <div>
                    <input
                      type="url"
                      value={supGroupLink}
                      onChange={(e) => setSupGroupLink(e.target.value)}
                      placeholder="رابط جروب الواتساب (اختياري) - https://chat.whatsapp.com/..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-xs cursor-pointer"
                  >
                    إضافة المورد
                  </button>
                </form>
              )}

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-4 py-2.5">اسم المورد</th>
                      <th className="px-4 py-2.5">رقم الهاتف</th>
                      <th className="px-4 py-2.5">رابط جروب الواتساب</th>
                      {canManageSuppliers() && <th className="px-4 py-2.5 text-center">إجراءات</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {suppliers.map((sup) => {
                      const isEditing = editingSupId === sup.id;
                      return (
                        <tr key={sup.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                          <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSupName}
                                onChange={(e) => setEditSupName(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                              />
                            ) : (
                              sup.name
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-[#c4c7c5] font-mono">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSupPhone}
                                onChange={(e) => setEditSupPhone(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                              />
                            ) : (
                              sup.phone || '-'
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-[#c4c7c5] font-mono text-[11px] max-w-[220px] truncate">
                            {isEditing ? (
                              <input
                                type="url"
                                value={editSupGroupLink}
                                onChange={(e) => setEditSupGroupLink(e.target.value)}
                                placeholder="https://chat.whatsapp.com/..."
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                              />
                            ) : sup.whatsapp_group_link ? (
                              <a
                                href={sup.whatsapp_group_link}
                                target="_blank"
                                rel="noreferrer"
                                className="text-emerald-600 dark:text-emerald-400 hover:underline"
                                title={sup.whatsapp_group_link}
                              >
                                🔗 جروب الواتساب
                              </a>
                            ) : (
                              '-'
                            )}
                          </td>
                          {canManageSuppliers() && (
                            <td className="px-4 py-3 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleSaveEditSupplier(sup.id)}
                                      className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition cursor-pointer"
                                      title="حفظ"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingSupId(null)}
                                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438] transition cursor-pointer"
                                      title="إلغاء"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditSupplier(sup.id, sup.name, sup.phone, sup.whatsapp_group_link)}
                                      className="p-1.5 rounded-lg text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                                      title="تعديل المورد"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (window.confirm(`هل أنت متأكد من حذف المورد "${sup.name}"؟`)) {
                                          deleteSupplier(sup.id);
                                        }
                                      }}
                                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                      title="حذف المورد"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          {/* 3. Workshops & Print Shops Management */}
          <div className="md:col-span-2 bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
            <h3 className="text-base font-extrabold text-purple-600 dark:text-purple-400 mb-4 flex items-center gap-2">
              <Factory className="w-5 h-5" />
              <span>🏭 الورش والمطابع الخارجية</span>
            </h3>

            {canManageSuppliers() && (
              <form
                onSubmit={handleAddWorkshop}
                className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-6 bg-slate-50 dark:bg-[#28292c]/80 p-4 rounded-2xl border border-slate-200/60 dark:border-[#3c4043]"
              >
                <input
                  type="text"
                  required
                  value={wrkName}
                  onChange={(e) => setWrkName(e.target.value)}
                  placeholder="اسم الورشة أو المطبعة"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
                <input
                  type="text"
                  value={wrkPhone}
                  onChange={(e) => setWrkPhone(e.target.value)}
                  placeholder="رقم الهاتف / الواتساب"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
                <input
                  type="url"
                  value={wrkGroupLink}
                  onChange={(e) => setWrkGroupLink(e.target.value)}
                  placeholder="رابط جروب الواتساب (اختياري) - https://chat.whatsapp.com/..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
                <input
                  type="text"
                  value={wrkNotes}
                  onChange={(e) => setWrkNotes(e.target.value)}
                  placeholder="ملاحظات (اختياري)"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
                <div className="md:col-span-2">
                  <div className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                    تخصص الورشة (اختر واحداً أو أكثر)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {WORKSHOP_TYPE_KEYS.map((key) => (
                      <label
                        key={key}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-bold cursor-pointer transition ${
                          wrkTypes.includes(key)
                            ? 'bg-purple-600 text-white border-purple-600'
                            : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-purple-400 dark:hover:border-purple-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="hidden"
                          checked={wrkTypes.includes(key)}
                          onChange={() => setWrkTypes((prev) => toggleWorkshopType(key, prev))}
                        />
                        {WORKSHOP_TYPE_LABELS[key]}
                      </label>
                    ))}
                  </div>
                </div>
                <button
                  type="submit"
                  className="md:col-span-2 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-xs cursor-pointer"
                >
                  إضافة الورشة
                </button>
              </form>
            )}

            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
              <table className="w-full text-xs text-start">
                <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                  <tr>
                    <th className="px-4 py-2.5">اسم الورشة / المطبعة</th>
                    <th className="px-4 py-2.5">التخصصات</th>
                    <th className="px-4 py-2.5">رقم الهاتف</th>
                    <th className="px-4 py-2.5">رابط جروب الواتساب</th>
                    <th className="px-4 py-2.5">ملاحظات</th>
                    {canManageSuppliers() && <th className="px-4 py-2.5 text-center">إجراءات</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                  {workshops.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-400 font-bold">
                        لا توجد ورش أو مطابع مسجلة بعد
                      </td>
                    </tr>
                  )}
                  {workshops.map((wrk) => {
                    const isEditing = editingWrkId === wrk.id;
                    return (
                      <tr key={wrk.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80 align-top">
                        <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkName}
                              onChange={(e) => setEditWrkName(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                            />
                          ) : (
                            wrk.name
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {isEditing ? (
                            <div className="flex flex-wrap gap-1.5">
                              {WORKSHOP_TYPE_KEYS.map((key) => (
                                <label
                                  key={key}
                                  className={`flex items-center gap-1 px-2 py-1 rounded-full border text-[10px] font-bold cursor-pointer transition ${
                                    editWrkTypes.includes(key)
                                      ? 'bg-purple-600 text-white border-purple-600'
                                      : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043]'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    className="hidden"
                                    checked={editWrkTypes.includes(key)}
                                    onChange={() =>
                                      setEditWrkTypes((prev) => toggleWorkshopType(key, prev))
                                    }
                                  />
                                  {WORKSHOP_TYPE_LABELS[key]}
                                </label>
                              ))}
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {(wrk.workshop_type || []).length > 0 ? (
                                (wrk.workshop_type || []).map((t) => (
                                  <span
                                    key={t}
                                    className="inline-block px-2 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 text-[10px] font-bold border border-purple-100 dark:border-purple-800/60"
                                  >
                                    {WORKSHOP_TYPE_LABELS[t] || t}
                                  </span>
                                ))
                              ) : (
                                <span className="text-slate-400">-</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-[#c4c7c5] font-mono">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkPhone}
                              onChange={(e) => setEditWrkPhone(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                            />
                          ) : (
                            wrk.phone || '-'
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-[#c4c7c5] font-mono text-[11px] max-w-[220px] truncate">
                          {isEditing ? (
                            <input
                              type="url"
                              value={editWrkGroupLink}
                              onChange={(e) => setEditWrkGroupLink(e.target.value)}
                              placeholder="https://chat.whatsapp.com/..."
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                            />
                          ) : wrk.whatsapp_group_link ? (
                            <a
                              href={wrk.whatsapp_group_link}
                              target="_blank"
                              rel="noreferrer"
                              className="text-emerald-600 dark:text-emerald-400 hover:underline"
                              title={wrk.whatsapp_group_link}
                            >
                              🔗 جروب الواتساب
                            </a>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-500 dark:text-[#9aa0a6] max-w-[180px] truncate">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkNotes}
                              onChange={(e) => setEditWrkNotes(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                            />
                          ) : (
                            wrk.notes || '-'
                          )}
                        </td>
                        {canManageSuppliers() && (
                          <td className="px-4 py-3 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditWorkshop(wrk.id)}
                                    className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition cursor-pointer"
                                    title="حفظ"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingWrkId(null)}
                                    className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438] transition cursor-pointer"
                                    title="إلغاء"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditWorkshop(wrk)}
                                    className="p-1.5 rounded-lg text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                                    title="تعديل الورشة"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (window.confirm(`هل أنت متأكد من حذف الورشة "${wrk.name}"؟`)) {
                                        deleteWorkshop(wrk.id);
                                      }
                                    }}
                                    className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                    title="حذف الورشة"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

        </div>
      )}

      {/* Navigation & UI Customization Tab (تخصيص التنقل والواجهة) */}
      {resolvedActiveTab === 'nav_customization' && hasNavCustomizePerm && (
        <form
          onSubmit={handleSaveNavigationPreferences}
          className="space-y-6 animate-in fade-in duration-150"
        >
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs p-5 sm:p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
                  <Palette className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    🎨 تخصيص التنقل والواجهة
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                    اختر أسلوب التنقل الأنسب لك وسيُحفظ تلقائياً على حسابك الشخصي أينما سجّلت الدخول.
                  </p>
                </div>
              </div>
              {uiPreferences.nav_mode === 'cards' && onOpenNavCards && (
                <button
                  type="button"
                  onClick={onOpenNavCards}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition cursor-pointer shrink-0"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>فتح صفحة كروت التنقل</span>
                </button>
              )}
            </div>

            {/* 1. Navigation Mode Picker */}
            <div className="space-y-3">
              <label className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                1. اختيار وضع التنقل داخل النظام:
              </label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Option A: Classic Sidebar */}
                <button
                  type="button"
                  onClick={() => setNavModeDraft('sidebar')}
                  className={`relative text-start p-5 rounded-3xl border-2 transition-all cursor-pointer flex flex-col gap-4 ${
                    navModeDraft === 'sidebar'
                      ? 'border-violet-600 bg-violet-50/40 dark:bg-violet-950/40 shadow-sm ring-2 ring-violet-200 dark:ring-violet-800/60'
                      : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-slate-300 dark:hover:border-[#5f6368]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center ${
                          navModeDraft === 'sidebar'
                            ? 'bg-violet-600 text-white'
                            : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                        }`}
                      >
                        <PanelLeft className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="block text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                          القائمة الجانبية الكلاسيكية (Sidebar)
                        </span>
                        <span className="block text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                          الشريط الجانبي القابل للطي مع القوائم المنسدلة
                        </span>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center border shrink-0 ${
                        navModeDraft === 'sidebar'
                          ? 'bg-violet-600 border-violet-600 text-white'
                          : 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  {/* Mini Visual Wireframe Preview */}
                  <div className="w-full h-24 rounded-2xl bg-slate-100 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] p-2 flex gap-2 overflow-hidden">
                    <div className="w-16 h-full rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-1.5 flex flex-col gap-1.5 shrink-0">
                      <div className="h-2.5 w-10 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                      <div className="h-2 w-full rounded-full bg-blue-500/80" />
                      <div className="h-1.5 w-9 rounded-full bg-slate-200 dark:bg-[#323438]" />
                      <div className="h-1.5 w-11 rounded-full bg-slate-200 dark:bg-[#323438]" />
                      <div className="h-1.5 w-8 rounded-full bg-slate-200 dark:bg-[#323438]" />
                    </div>
                    <div className="flex-1 h-full rounded-xl bg-white/80 dark:bg-[#1e1f20]/80 border border-slate-200/60 dark:border-[#3c4043] p-2 flex flex-col gap-1.5">
                      <div className="h-2.5 w-24 rounded-full bg-slate-300 dark:bg-[#3c4043]" />
                      <div className="grid grid-cols-3 gap-1.5 flex-1">
                        <div className="rounded-lg bg-slate-200/70 dark:bg-[#323438]" />
                        <div className="rounded-lg bg-slate-200/70 dark:bg-[#323438]" />
                        <div className="rounded-lg bg-slate-200/70 dark:bg-[#323438]" />
                      </div>
                    </div>
                  </div>
                </button>

                {/* Option B: Cards Launcher */}
                <button
                  type="button"
                  onClick={() => setNavModeDraft('cards')}
                  className={`relative text-start p-5 rounded-3xl border-2 transition-all cursor-pointer flex flex-col gap-4 ${
                    navModeDraft === 'cards'
                      ? 'border-violet-600 bg-violet-50/40 dark:bg-violet-950/40 shadow-sm ring-2 ring-violet-200 dark:ring-violet-800/60'
                      : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-slate-300 dark:hover:border-[#5f6368]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center ${
                          navModeDraft === 'cards'
                            ? 'bg-violet-600 text-white'
                            : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                        }`}
                      >
                        <LayoutGrid className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="block text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                          وضع كروت التنقل (Cards Launcher)
                        </span>
                        <span className="block text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                          شريط أدوات رفيع + صفحة كروت قابلة للترتيب والتخصيص بالسحب والإفلات
                        </span>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center border shrink-0 ${
                        navModeDraft === 'cards'
                          ? 'bg-violet-600 border-violet-600 text-white'
                          : 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  {/* Mini Visual Wireframe Preview */}
                  <div className="w-full h-24 rounded-2xl bg-slate-100 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] p-2 flex gap-2 overflow-hidden">
                    <div className="w-7 h-full rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] py-1.5 flex flex-col items-center gap-1.5 shrink-0">
                      <div className="w-3.5 h-3.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                      <div className="w-3.5 h-3.5 rounded-full bg-blue-500" />
                      <div className="w-3.5 h-3.5 rounded-md bg-violet-600" />
                    </div>
                    <div className="flex-1 h-full rounded-xl bg-white/80 dark:bg-[#1e1f20]/80 border border-slate-200/60 dark:border-[#3c4043] p-2 grid grid-cols-4 gap-1.5">
                      <div className="rounded-lg bg-blue-100 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60" />
                      <div className="rounded-lg bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60" />
                      <div className="rounded-lg bg-amber-100 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60" />
                      <div className="rounded-lg bg-purple-100 dark:bg-purple-950/50 border border-purple-200 dark:border-purple-800/60" />
                      <div className="rounded-lg bg-rose-100 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60" />
                      <div className="rounded-lg bg-indigo-100 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60" />
                      <div className="rounded-lg bg-teal-100 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800/60" />
                      <div className="rounded-lg bg-slate-200/80 dark:bg-[#323438] border border-slate-300 dark:border-[#3c4043]" />
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* 2. Settings Display & Navigation Mode Picker (نمط عرض وتصفح الإعدادات) */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  2. نمط عرض وتصفح الإعدادات:
                </label>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                  اختر طريقة تصفح أقسام الإعدادات بدون تكدس أزرار علوية
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {/* Option 1: Auto */}
                <button
                  type="button"
                  onClick={() => setSettingsLayoutModeDraft('auto')}
                  className={`relative text-start p-4 rounded-2xl border-2 transition-all cursor-pointer flex flex-col gap-3 ${
                    settingsLayoutModeDraft === 'auto'
                      ? 'border-indigo-600 dark:border-[#8ab4f8] bg-indigo-50/40 dark:bg-[#8ab4f8]/10 shadow-sm'
                      : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-slate-300 dark:hover:border-[#5f6368]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        settingsLayoutModeDraft === 'auto'
                          ? 'bg-indigo-600 text-white dark:bg-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                      }`}
                    >
                      <Wand2 className="w-4 h-4" />
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                        settingsLayoutModeDraft === 'auto'
                          ? 'bg-indigo-600 border-indigo-600 text-white dark:bg-[#8ab4f8] dark:border-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-transparent'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  </div>
                  <div className="space-y-1">
                    <span className="block text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      تلقائي حسب وضع التنقل
                    </span>
                    <span className="block text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                      يبدّل القائمة الجانبية في الوضع الكلاسيكي، ويعرض لوحة كروت الإعدادات في وضع كروت التنقل
                    </span>
                  </div>
                </button>

                {/* Option 2: Sidebar Swap */}
                <button
                  type="button"
                  onClick={() => setSettingsLayoutModeDraft('sidebar_swap')}
                  className={`relative text-start p-4 rounded-2xl border-2 transition-all cursor-pointer flex flex-col gap-3 ${
                    settingsLayoutModeDraft === 'sidebar_swap'
                      ? 'border-indigo-600 dark:border-[#8ab4f8] bg-indigo-50/40 dark:bg-[#8ab4f8]/10 shadow-sm'
                      : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-slate-300 dark:hover:border-[#5f6368]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        settingsLayoutModeDraft === 'sidebar_swap'
                          ? 'bg-indigo-600 text-white dark:bg-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                      }`}
                    >
                      <PanelLeft className="w-4 h-4" />
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                        settingsLayoutModeDraft === 'sidebar_swap'
                          ? 'bg-indigo-600 border-indigo-600 text-white dark:bg-[#8ab4f8] dark:border-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-transparent'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  </div>
                  <div className="space-y-1">
                    <span className="block text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      تبديل القائمة الجانبية (قائمة إعدادات جانبية)
                    </span>
                    <span className="block text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                      تتحول القائمة الجانبية مؤقتاً لأقسام الإعدادات بدون تكدس أزرار علوية
                    </span>
                  </div>
                </button>

                {/* Option 3: Card Hub */}
                <button
                  type="button"
                  onClick={() => setSettingsLayoutModeDraft('card_hub')}
                  className={`relative text-start p-4 rounded-2xl border-2 transition-all cursor-pointer flex flex-col gap-3 ${
                    settingsLayoutModeDraft === 'card_hub'
                      ? 'border-indigo-600 dark:border-[#8ab4f8] bg-indigo-50/40 dark:bg-[#8ab4f8]/10 shadow-sm'
                      : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-slate-300 dark:hover:border-[#5f6368]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        settingsLayoutModeDraft === 'card_hub'
                          ? 'bg-indigo-600 text-white dark:bg-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                      }`}
                    >
                      <LayoutGrid className="w-4 h-4" />
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                        settingsLayoutModeDraft === 'card_hub'
                          ? 'bg-indigo-600 border-indigo-600 text-white dark:bg-[#8ab4f8] dark:border-[#8ab4f8] dark:text-[#131314]'
                          : 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-transparent'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  </div>
                  <div className="space-y-1">
                    <span className="block text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      لوحة كروت الإعدادات (Card Hub)
                    </span>
                    <span className="block text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                      شبكة كروت منظمة للإعدادات مع شريط تنقل علوي مختصر — متاحة حتى أثناء استخدام القائمة الجانبية
                    </span>
                  </div>
                </button>
              </div>
            </div>

            {/* 3. Accordion Mode Switch */}
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200/80 dark:border-[#3c4043] flex items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  3. فتح مجموعة واحدة فقط في المرة داخل القائمة الجانبية (Accordion Mode)
                </p>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                  عند التفعيل (الافتراضي)، فتح أي مجموعة مثل المخازن أو متابعة الإنتاج أو الموارد البشرية يغلق تلقائياً المجموعات الأخرى لمنع طول القائمة. عند التعطيل يمكنك فتح أكثر من مجموعة معاً.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={accordionModeDraft}
                onClick={() => setAccordionModeDraft((v) => !v)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  accordionModeDraft ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-[#3c4043]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                    accordionModeDraft ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* 4. Reset Layout & Save Actions */}
            <div className="pt-2 border-t border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setResetLayoutModalOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-xs font-black transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>↺ إعادة إلى الشكل الأصلي</span>
              </button>

              <button
                type="submit"
                disabled={savingNavPrefs}
                className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition disabled:opacity-60 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>
                  {savingNavPrefs ? 'جارٍ الحفظ والتطبيق...' : 'حفظ وتطبيق التفضيلات'}
                </span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB: Quick Search & Shortcuts Guide (دليل البحث السريع والاختصارات) */}
      {resolvedActiveTab === 'search_shortcuts' && (
        <div className="space-y-5">
          <div className="bg-gradient-to-l from-indigo-600 to-indigo-700 dark:from-indigo-700 dark:to-indigo-900 text-white rounded-3xl p-6 shadow-md flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-[11px] font-black">
                <Search className="w-3.5 h-3.5" />
                <span>البحث الشامل السريع ({quickSearchShortcut})</span>
              </div>
              <h3 className="text-lg sm:text-xl font-black">
                دليل البحث السريع والاختصارات في النظام
              </h3>
              <p className="text-xs text-indigo-100 leading-relaxed">
                تنقّل بين جميع صفحات المصنع وافتح أي موديل أو فاتورة أو موظف أو خامة في أقل من ثانية واحدة
                باستخدام لوحة المفاتيح فقط (سواء كانت لغة الكيبورد عربية أو إنجليزية) — مع احترام كامل لصلاحيات كل مستخدم.
              </p>
            </div>

            {onOpenGlobalSearch && (
              <button
                type="button"
                onClick={onOpenGlobalSearch}
                className="shrink-0 inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] hover:bg-indigo-50 dark:hover:bg-[#28292c] font-black text-xs sm:text-sm shadow-md transition cursor-pointer"
              >
                <span>🚀 جرّب البحث السريع الآن</span>
                <kbd className="font-mono text-[11px] px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043]" dir="ltr">
                  {quickSearchShortcut}
                </kbd>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Keyboard Shortcuts Card */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2.5 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-indigo-50 dark:bg-[#28292c] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center">
                    <Keyboard className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">اختصارات لوحة المفاتيح</h4>
                    <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">تعمل من أي صفحة فوراً بالعربي والإنجليزي</p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-[#28292c] border border-indigo-200/80 dark:border-[#3c4043] text-[10px] font-black text-indigo-700 dark:text-[#8ab4f8]">
                  جهازك الحالي: {isMac ? 'macOS' : 'Windows / Linux'}
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-indigo-50/60 dark:bg-[#28292c] border border-indigo-200/80 dark:border-[#8ab4f8]/40">
                  <div className="min-w-0">
                    <span className="block font-black text-slate-900 dark:text-[#e3e3e3]">
                      الاختصار الرئيسي على جهازك (يدعم العربي «ن» والإنجليزي «K»)
                    </span>
                    <span className="block text-[10.5px] text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                      يعمل تلقائياً بدون تحويلك لشريط عنوان المتصفح
                    </span>
                  </div>
                  <kbd
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-indigo-300 dark:border-[#8ab4f8]/50 font-mono font-black text-[11px] text-indigo-700 dark:text-[#8ab4f8] shadow-2xs shrink-0"
                    dir="ltr"
                  >
                    {quickSearchShortcut}
                  </kbd>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                  <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">اختصار بديل سريع من أي مكان</span>
                  <kbd
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-mono font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs shrink-0"
                    dir="ltr"
                  >
                    {quickSearchSecondaryShortcut}
                  </kbd>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                  <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">فتح البحث السريع بضغطة واحدة (خارج حقول الكتابة)</span>
                  <kbd
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-mono font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs shrink-0"
                    dir="ltr"
                  >
                    /
                  </kbd>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                  <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">التنقل بين النتائج لأعلى ولأسفل</span>
                  <div className="flex items-center gap-1 font-mono" dir="ltr">
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs">↑</kbd>
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs">↓</kbd>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                  <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">فتح النتيجة المحددة فوراً</span>
                  <kbd className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-mono font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs">
                    Enter
                  </kbd>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                  <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">إغلاق نافذة البحث والعودة لعملك</span>
                  <kbd className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] font-mono font-black text-[11px] text-slate-800 dark:text-[#e3e3e3] shadow-2xs">
                    Esc
                  </kbd>
                </div>
              </div>
            </div>

            {/* What You Can Search + Permissions Card */}
            <div className="space-y-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-5 shadow-xs space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <Search className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">أمثلة لما يمكنك البحث عنه</h4>
                    <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">نتائج الصفحات فورية (0ms) والسجلات الحية تلقائياً</p>
                  </div>
                </div>

                <ul className="space-y-2 text-xs text-slate-700 dark:text-[#e3e3e3]">
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">• صفحات النظام المصرح بها:</strong> اكتب «الدست»، «الفواتير»، «المرتبات»، «المخزن التام»، «المطابع»، أو «المكن».
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">• الموديلات:</strong> ابحث بكود الموديل (مثل <span className="font-mono font-bold">MOD-101</span>) أو المصنع أو الوصف لفتحه مباشرة.
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">• الموظفون (HR):</strong> ابحث باسم الموظف أو كود البصمة (مثل <span className="font-mono font-bold">1042</span>).
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">• العملاء والفواتير:</strong> ابحث باسم العميل أو رقم الفاتورة (مثل <span className="font-mono font-bold">1005</span>).
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043]">
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">• الأقمشة والإكسسوارات:</strong> ابحث باسم القماش، كود اللون، أو كود الإكسسوار.
                  </li>
                </ul>
              </div>

              <div className="bg-amber-50/80 dark:bg-amber-950/40 rounded-3xl border border-amber-200 dark:border-amber-800/60 p-4 space-y-1.5">
                <h4 className="text-xs font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span>كيف يحترم البحث صلاحيات كل مستخدم؟</span>
                </h4>
                <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                  يتم التحقق من صلاحياتك في <strong>السيرفر (الباك إند)</strong> قبل إرجاع أي نتيجة: لا تظهر
                  بيانات العملاء أو الفواتير إلا لمن يملك صلاحية الحسابات المخصصة، ولا يظهر الموظفون إلا لمن يملك
                  صلاحية الموارد البشرية مع الالتزام الصارم بمستويات الرؤية الهرمية (Rank)، وكذلك المخازن والموديلات.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
        </>
      )}

      {/* Confirm Reset Navigation Layout Modal */}
      <ResetNavLayoutModal
        isOpen={resetLayoutModalOpen}
        isBusy={resettingLayout}
        onCancel={() => setResetLayoutModalOpen(false)}
        onConfirm={handleConfirmResetNavLayout}
      />

      {/* Standalone Edit User Permissions & Password Modal */}
      {selectedUserForModal && (
        <EditUserModal
          user={selectedUserForModal}
          onClose={() => setSelectedUserForModal(null)}
          onSave={(userId, permissions, newPassword, newRole, roleId, newRank, delegatablePermissions, customNotificationPermissions) => {
            updateUserPermissionsAndPassword(
              userId,
              permissions,
              newPassword,
              newRole,
              roleId,
              newRank,
              delegatablePermissions,
              customNotificationPermissions
            );
            setSelectedUserForModal(null);
          }}
        />
      )}
    </div>
  );
};