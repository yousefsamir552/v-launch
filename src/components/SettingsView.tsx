import React, { useState, useEffect } from 'react';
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
  Moon
} from 'lucide-react';
import {
  NavigationMode,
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
import { toLatinDigits } from '../utils/latinDigits';

interface SettingsViewProps {
  onOpenLogs: () => void;
  onOpenNavCards?: () => void;
  onOpenGlobalSearch?: () => void;
}

type SettingsTab =
  | 'notifications_sound'
  | 'users'
  | 'roles'
  | 'global_settings'
  | 'accessory_groups'
  | 'sizes_suppliers'
  | 'nav_customization'
  | 'search_shortcuts';

export const SettingsView: React.FC<SettingsViewProps> = ({
  onOpenLogs,
  onOpenNavCards,
  onOpenGlobalSearch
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

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (canManageUsers()) return 'users';
    if (canManagePermissions()) return 'roles';
    if (canViewGlobalSettings()) return 'global_settings';
    if (canManageSizes() || canManageSuppliers()) return 'sizes_suppliers';
    if (canCustomizeNavigation()) return 'nav_customization';
    return 'notifications_sound';
  });

  // Navigation & UI Customization Form State
  const [navModeDraft, setNavModeDraft] = useState<NavigationMode>(uiPreferences.nav_mode);
  const [accordionModeDraft, setAccordionModeDraft] = useState<boolean>(
    uiPreferences.accordion_mode
  );
  const [savingNavPrefs, setSavingNavPrefs] = useState(false);

  useEffect(() => {
    setNavModeDraft(uiPreferences.nav_mode);
    setAccordionModeDraft(uiPreferences.accordion_mode);
  }, [uiPreferences.nav_mode, uiPreferences.accordion_mode]);

  const handleSaveNavigationPreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingNavPrefs || !hasNavCustomizePerm) return;
    setSavingNavPrefs(true);
    try {
      const result = await updateUiPreferences({
        nav_mode: navModeDraft,
        accordion_mode: accordionModeDraft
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

  // White-Label Factory Branding Form State
  const [wlCompanyName, setWlCompanyName] = useState(branding.company_name || 'Joneer');
  const [wlCompanySubtitle, setWlCompanySubtitle] = useState(branding.company_subtitle || '');
  const [wlCompanyPhone, setWlCompanyPhone] = useState(branding.company_phone || '');
  const [wlCompanyAddress, setWlCompanyAddress] = useState(branding.company_address || '');
  const [wlSaving, setWlSaving] = useState(false);
  const [wlLogoUploading, setWlLogoUploading] = useState(false);
  const [wlLogoRemoving, setWlLogoRemoving] = useState(false);
  const [wlLogoError, setWlLogoError] = useState('');

  useEffect(() => {
    setWlCompanyName(branding.company_name || 'Joneer');
    setWlCompanySubtitle(branding.company_subtitle || '');
    setWlCompanyPhone(branding.company_phone || '');
    setWlCompanyAddress(branding.company_address || '');
  }, [branding]);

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
      const updated = await updateBranding({
        company_name: cleanName,
        company_subtitle: wlCompanySubtitle.trim(),
        company_phone: toLatinDigits(wlCompanyPhone).trim(),
        company_address: wlCompanyAddress.trim()
      });
      setSiteName(updated.company_name);
      addFlashMessage('تم حفظ هوية المصنع وتطبيقها في كامل النظام والمطبوعات بنجاح', 'success');
      refreshState();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ هوية المصنع', 'danger');
    } finally {
      setWlSaving(false);
    }
  };

  const handleUploadWhiteLabelLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canEditHeaderSettings()) return;
    setWlLogoError('');
    setWlLogoUploading(true);
    try {
      const updated = await uploadBrandingLogo(file);
      if (updated.company_logo_url) {
        setSiteLogo(updated.company_logo_url);
      }
      addFlashMessage('تم رفع وتحديث شعار المصنع على السحابة بنجاح', 'success');
      refreshState();
    } catch (err: any) {
      const msg = err?.message || 'فشل رفع شعار المصنع. يرجى المحاولة مرة أخرى.';
      setWlLogoError(msg);
      addFlashMessage(msg, 'danger');
    } finally {
      setWlLogoUploading(false);
    }
  };

  const handleRemoveWhiteLabelLogo = async () => {
    if (!canEditHeaderSettings() || wlLogoRemoving) return;
    setWlLogoError('');
    setWlLogoRemoving(true);
    try {
      await removeBrandingLogo();
      setSiteLogo('🏭');
      addFlashMessage('تمت إزالة شعار المصنع واستعادة الشعار الافتراضي', 'info');
      refreshState();
    } catch (err: any) {
      const msg = err?.message || 'تعذر إزالة شعار المصنع';
      setWlLogoError(msg);
      addFlashMessage(msg, 'danger');
    } finally {
      setWlLogoRemoving(false);
    }
  };

  // Global Settings Form State (Task 3 + Favorite Accessories)
  const [siteName, setSiteName] = useState(globalSettings.site_name);
  const [siteLogo, setSiteLogo] = useState(globalSettings.logo);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoUploadError, setLogoUploadError] = useState('');
  const [footerTitle, setFooterTitle] = useState(globalSettings.footer_title);
  const [copyrightText, setCopyrightText] = useState(globalSettings.copyright_text);
  const [whatsappTemplate, setWhatsappTemplate] = useState(globalSettings.whatsapp_supplier_template);
  const [sewingInstructions, setSewingInstructions] = useState(globalSettings.default_sewing_instructions);
  const [internalTemplates, setInternalTemplates] = useState<string[]>(
    globalSettings.internal_message_templates || []
  );
  const [newInternalTemplate, setNewInternalTemplate] = useState('');

  useEffect(() => {
    setSiteName(globalSettings.site_name || 'نظام إدارة المصنع');
    setSiteLogo(globalSettings.logo || '🏭');
    setFooterTitle(globalSettings.footer_title || '');
    setCopyrightText(globalSettings.copyright_text || '');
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

  const handleLogoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLogoUploadError('');
    setLogoUploading(true);
    try {
      const uploaded = await api.uploadImage(file, 'settings');
      setSiteLogo(uploaded.url);
    } catch (err: any) {
      setLogoUploadError(err?.message || 'فشل رفع الشعار. يرجى المحاولة مرة أخرى.');
    } finally {
      setLogoUploading(false);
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

  const handleSaveGlobalSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateGlobalSettings({
      site_name: siteName.trim() || 'نظام إدارة المصنع',
      logo: siteLogo.trim() || '🏭',
      footer_title: footerTitle.trim(),
      copyright_text: copyrightText.trim(),
      whatsapp_supplier_template: whatsappTemplate,
      default_sewing_instructions: sewingInstructions,
      internal_message_templates: internalTemplates
    });
  };

  const isImageLogo =
    siteLogo.startsWith('http://') ||
    siteLogo.startsWith('https://') ||
    siteLogo.startsWith('data:image/') ||
    siteLogo.startsWith('/');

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
  // فحص واسترداد خامات الموديلات المحذوفة سابقاً (sudo / مدير النظام)
  // -------------------------------------------------------------------------
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundReport, setRefundReport] = useState<any | null>(null);

  const handleRefundDeletedInventory = async () => {
    if (!isSudo && !canManagePermissions()) return;
    setRefundBusy(true);
    setRefundReport(null);
    try {
      const result = await api.refundDeletedInventory();
      setRefundReport(result);
      const count = result?.total_models_refunded ?? 0;
      if (count > 0) {
        addFlashMessage(
          `تم استرداد خامات وإكسسوارات ${count} موديل محذوف إلى المخزن بنجاح (قماش ${
            result?.total_fabric_quantity ?? 0
          } + إكسسوارات ${result?.total_accessories_quantity ?? 0})`,
          'success'
        );
      } else {
        addFlashMessage('لا توجد موديلات محذوفة لها خامات مصروفة بانتظار الاسترداد', 'info');
      }
      await refreshState();
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل فحص واسترداد خامات الموديلات المحذوفة', 'danger');
    } finally {
      setRefundBusy(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight flex items-center gap-2">
            <span>⚙️ إعدادات النظام والصلاحيات والإعدادات العامة</span>
          </h2>
          <p className="text-slate-500 dark:text-slate-400 text-sm mt-0.5">
            إدارة الحسابات، الصلاحيات الديناميكية، إعدادات الموقع والأدوات العامة، فئات المقاسات، والموردين
          </p>
        </div>

        {/* Top Settings Tabs */}
        <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab('notifications_sound')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'notifications_sound'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/50'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>الإشعارات والأصوات</span>
          </button>

          {hasUsersPerm && (
            <button
              onClick={() => setActiveTab('users')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'users'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-700'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>إدارة الموظفين</span>
              <span className="px-1.5 py-0.2 bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100 text-[10px] rounded-full">
                {visibleUsers.length}
              </span>
            </button>
          )}

          {hasRolesPerm && (
            <button
              onClick={() => setActiveTab('roles')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'roles'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-bold'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>إدارة الصلاحيات</span>
            </button>
          )}

          {hasGlobalSettingsPerm && (
            <button
              onClick={() => setActiveTab('global_settings')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'global_settings'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-emerald-700 dark:text-emerald-300 hover:text-emerald-900 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 font-bold'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>الإعدادات والأدوات العامة</span>
            </button>
          )}

          {hasGlobalSettingsPerm && (
            <button
              onClick={() => setActiveTab('accessory_groups')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'accessory_groups'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-950/50 font-bold'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>مجموعات الإكسسوارات</span>
              <span
                className={`px-1.5 py-0.2 text-[10px] rounded-full font-mono ${
                  activeTab === 'accessory_groups'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200'
                }`}
              >
                {toLatinDigits((globalSettings.accessory_groups || []).length)}
              </span>
            </button>
          )}

          {hasSizesOrSuppliersPerm && (
            <button
              onClick={() => setActiveTab('sizes_suppliers')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'sizes_suppliers'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-700'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>المقاسات والموردين والورش</span>
            </button>
          )}

          {hasNavCustomizePerm && (
            <button
              onClick={() => setActiveTab('nav_customization')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'nav_customization'
                  ? 'bg-violet-600 text-white shadow-xs'
                  : 'text-violet-700 dark:text-violet-300 hover:text-violet-900 dark:hover:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/50 font-bold'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              <span>🎨 تخصيص التنقل والواجهة</span>
            </button>
          )}

          <button
            onClick={() => setActiveTab('search_shortcuts')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'search_shortcuts'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-bold'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>دليل البحث السريع والاختصارات</span>
          </button>

          {hasAuditLogsPerm && (
            <button
              onClick={onOpenLogs}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-700 transition cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              <span>سجل التدقيق</span>
            </button>
          )}
        </div>
      </div>

      {/* Personal Notifications & Sound Center (Visible to all logged-in users & Sudo) */}
      {activeTab === 'notifications_sound' && <NotificationSoundSettingsPanel />}

      {/* Tab: Accessory Groups & Quick Favorites (Dedicated Tab) */}
      {activeTab === 'accessory_groups' && hasGlobalSettingsPerm && (
        <AccessoryGroupsManager open mode="inline" onClose={() => {}} />
      )}

      {/* Tab 1: Roles Management */}
      {activeTab === 'roles' && hasRolesPerm && <RoleManagementSection />}

      {/* Tab 2: Global Site Settings & General Tools */}
      {activeTab === 'global_settings' && hasGlobalSettingsPerm && (
        <div className="space-y-6">
          {/* Section 0: White-Label Factory Branding (تخصيص هوية المصنع) */}
          <form
            onSubmit={handleSaveWhiteLabelBranding}
            className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs p-4 sm:p-6 space-y-5"
          >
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
                    تُطبَّق تلقائياً على شاشة الدخول، الشريط الجانبي، عنوان المتصفح، وجميع أوراق ومطبوعات A4 والفواتير وكشوف الرواتب.
                  </p>
                </div>
              </div>

              {canEditHeaderSettings() ? (
                <button
                  type="submit"
                  disabled={wlSaving || wlLogoUploading || wlLogoRemoving}
                  className="w-full sm:w-auto justify-center px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-sm transition flex items-center gap-2 cursor-pointer shrink-0"
                >
                  {wlSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{wlSaving ? 'جارٍ الحفظ...' : 'حفظ الهوية'}</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[11px] font-bold shrink-0">
                  <Lock className="w-3.5 h-3.5" />
                  للعرض فقط
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* Branding Text Inputs */}
              <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                    <span>رقم الهاتف (يظهر في المطبوعات والفواتير)</span>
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
                    <span>العنوان (يظهر في المطبوعات والفواتير)</span>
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
              </div>

              {/* Factory Logo Upload + Live Light & Dark Mode Preview */}
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
                <div>
                  <span className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3] mb-2">
                    لوجو المصنع (معاينة في الوضع الفاتح والداكن)
                  </span>
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* Light Mode Preview Tile */}
                    <div
                      className="rounded-xl border border-slate-200 p-3 flex flex-col items-center justify-center gap-1.5"
                      style={{ backgroundColor: '#ffffff', color: '#0f172a' }}
                    >
                      <div className="w-12 h-12 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden p-1">
                        {branding.company_logo_url ? (
                          <img
                            src={branding.company_logo_url}
                            alt={wlCompanyName}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Factory className="w-6 h-6 text-indigo-600" />
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
                        <Sun className="w-3 h-3" />
                        فاتح
                      </span>
                    </div>

                    {/* Dark Mode Preview Tile */}
                    <div
                      className="rounded-xl border p-3 flex flex-col items-center justify-center gap-1.5"
                      style={{
                        backgroundColor: '#1e1f20',
                        borderColor: '#3c4043',
                        color: '#e3e3e3'
                      }}
                    >
                      <div
                        className="w-12 h-12 rounded-xl border flex items-center justify-center overflow-hidden p-1"
                        style={{
                          backgroundColor: branding.company_logo_url ? '#ffffff' : '#28292c',
                          borderColor: '#3c4043'
                        }}
                      >
                        {branding.company_logo_url ? (
                          <img
                            src={branding.company_logo_url}
                            alt={wlCompanyName}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Factory className="w-6 h-6" style={{ color: '#8ab4f8' }} />
                        )}
                      </div>
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-bold"
                        style={{ color: '#c4c7c5' }}
                      >
                        <Moon className="w-3 h-3" />
                        داكن
                      </span>
                    </div>
                  </div>
                </div>

                {wlLogoError && (
                  <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                    {wlLogoError}
                  </p>
                )}

                {canEditHeaderSettings() && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label
                      className={`flex-1 justify-center px-3 py-2 rounded-xl text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 transition ${
                        wlLogoUploading
                          ? 'bg-slate-400 dark:bg-slate-600 cursor-wait'
                          : 'bg-indigo-600 hover:bg-indigo-700'
                      }`}
                    >
                      {wlLogoUploading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>{wlLogoUploading ? 'جارٍ الرفع...' : 'رفع لوجو المصنع'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={handleUploadWhiteLabelLogo}
                        disabled={wlLogoUploading || wlLogoRemoving}
                        className="hidden"
                      />
                    </label>

                    {branding.company_logo_url && (
                      <button
                        type="button"
                        onClick={handleRemoveWhiteLabelLogo}
                        disabled={wlLogoRemoving || wlLogoUploading}
                        className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                        title="إزالة الشعار واستعادة الافتراضي"
                      >
                        {wlLogoRemoving ? (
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
          </form>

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

        <form onSubmit={handleSaveGlobalSettings} className="space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 rounded-2xl bg-emerald-600 text-white shadow-xs shrink-0">
                  <Globe className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100">
                    الإعدادات والأدوات العامة
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    تحكم ديناميكي في هوية الموقع، الشعار، الفوتر، ونصوص الرسائل الجاهزة.
                  </p>
                </div>
              </div>

              <button
                type="submit"
                disabled={logoUploading || (!canEditHeaderSettings() && !canEditMessageTemplates())}
                className="w-full sm:w-auto justify-center px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-sm transition flex items-center gap-2 cursor-pointer shrink-0"
              >
                <Save className="w-4 h-4" />
                <span>حفظ وتطبيق الإعدادات العامة</span>
              </button>
            </div>

            {/* Part A: Header, Logo & Footer Settings (Controlled by edit_header_settings) */}
            <div className="bg-slate-50/70 dark:bg-slate-800/50 rounded-3xl p-4 sm:p-5 border border-slate-200/90 dark:border-slate-800 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <span>🏢 هوية الموقع والهيدر والفوتر (Header, Logo & Footer)</span>
                </h4>
                {!canEditHeaderSettings() && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                    <Lock className="w-3 h-3" />
                    للعرض فقط (يتطلب صلاحية تعديل الهيدر)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    اسم الموقع / المصنع (يظهر في القائمة والمطبوعات) *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!canEditHeaderSettings()}
                    value={siteName}
                    onChange={(e) => setSiteName(e.target.value)}
                    placeholder="مثال: مصنع النور للملابس الجاهزة"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    شعار الموقع (Logo — رابط صورة، رفع ملف، أو رمز)
                  </label>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <div className="w-11 h-11 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                        {isImageLogo ? (
                          <img src={siteLogo} alt="Logo Preview" className="w-full h-full object-contain p-1" />
                        ) : (
                          <span className="text-xl">{siteLogo || '🏭'}</span>
                        )}
                      </div>
                      <input
                        type="text"
                        disabled={!canEditHeaderSettings()}
                        value={siteLogo}
                        onChange={(e) => setSiteLogo(e.target.value)}
                        placeholder="رابط الشعار أو رمز (🏭)"
                        className="flex-1 min-w-0 w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    {canEditHeaderSettings() && (
                      <label
                        className={`w-full sm:w-auto justify-center px-3.5 py-2.5 rounded-xl text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shrink-0 transition ${
                          logoUploading ? 'bg-slate-400 dark:bg-slate-600 cursor-wait' : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{logoUploading ? 'جارٍ الرفع...' : 'رفع شعار'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleLogoFileUpload}
                          disabled={logoUploading}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>
                  {logoUploadError && (
                    <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-1">{logoUploadError}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    النص التعريفي في الفوتر (Footer Title)
                  </label>
                  <input
                    type="text"
                    disabled={!canEditHeaderSettings()}
                    value={footerTitle}
                    onChange={(e) => setFooterTitle(e.target.value)}
                    placeholder="🏭 نظام إدارة المصنع المتكامل - مصانع الملابس الجاهزة"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    جملة حقوق الملكية في الفوتر (Copyright Text) *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!canEditHeaderSettings()}
                    value={copyrightText}
                    onChange={(e) => setCopyrightText(e.target.value)}
                    placeholder="تم التطوير لدعم دورة الإنتاج الشاملة © 2026"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            {/* Part C: Message Templates & Default Sewing Print Instructions */}
            <div className="bg-emerald-50/40 dark:bg-emerald-950/40 rounded-3xl p-4 sm:p-5 border border-emerald-200/90 dark:border-emerald-800/60 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-extrabold text-sm text-emerald-950 dark:text-emerald-200 flex items-center gap-2">
                  <MessageCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>💬 نصوص الرسائل الجاهزة وتعليمات طباعة المكن الافتراضية</span>
                </h4>
                {!canEditMessageTemplates() && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                    <Lock className="w-3 h-3" />
                    للعرض فقط (يتطلب صلاحية تعديل الرسائل)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* WhatsApp Supplier Message Template */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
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
                        className="text-[10px] font-bold text-slate-500 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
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
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold leading-relaxed focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-normal">
                    المتغيرات المتاحة للاستبدال التلقائي:{' '}
                    <code className="bg-slate-100 dark:bg-slate-800 px-1 rounded text-emerald-800 dark:text-emerald-300">{'{item_name}'}</code> اسم الخامة/الإكسسوار،{' '}
                    <code className="bg-slate-100 dark:bg-slate-800 px-1 rounded text-emerald-800 dark:text-emerald-300">{'{code}'}</code> الكود/اللون،{' '}
                    <code className="bg-slate-100 dark:bg-slate-800 px-1 rounded text-emerald-800 dark:text-emerald-300">{'{quantity}'}</code> الكمية المطلوبة،{' '}
                    <code className="bg-slate-100 dark:bg-slate-800 px-1 rounded text-emerald-800 dark:text-emerald-300">{'{unit}'}</code> الوحدة،{' '}
                    <code className="bg-slate-100 dark:bg-slate-800 px-1 rounded text-emerald-800 dark:text-emerald-300">{'{available}'}</code> الرصيد المتاح.
                  </p>
                </div>

                {/* Default Sewing Print Instructions */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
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
                        className="text-[10px] font-bold text-slate-500 dark:text-slate-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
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
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold leading-relaxed focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:opacity-60 text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-normal">
                    يظهر هذا النص تلقائياً في القسم السفلي للتعليمات والملاحظات في صفحة <strong>طباعة المكن</strong> التي تذهب للورش، مع إمكانية تعديله قبل الطباعة.
                  </p>
                </div>
              </div>

              {/* Ready-made Internal Message Templates */}
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-3">
                <label className="block text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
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
                      className="flex-1 min-w-0 w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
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
        <FactoryBrandsSection />
        <CustomIconsManagerSection />

        {/* Advanced Admin Maintenance Tools (Refund Deleted Inventory + Sudo Factory Reset) */}
        {(isSudo || canManagePermissions()) && (
          <div className="grid gap-4 lg:grid-cols-2">
            {/* فحص واسترداد خامات الموديلات المحذوفة سابقاً — sudo / مدير النظام */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-indigo-200 dark:border-[#3c4043] shadow-xs p-5 space-y-3">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-[#8ab4f8]">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    استرداد خامات الموديلات المحذوفة سابقاً
                  </h3>
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] leading-relaxed mt-1">
                    فحص آمن للموديلات المحذوفة سابقاً وإعادة ما صُرف فعلياً من قماش وإكسسوارات
                    إلى المخزن. لا يُكرَّر الاسترداد أبداً حتى عند الضغط أكثر من مرة.
                  </p>
                </div>
              </div>

              {refundReport && (
                <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-2 max-h-60 overflow-y-auto">
                  <p className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                    نتيجة الفحص: {toLatinDigits(refundReport.total_models_refunded ?? 0)} موديل تم استرداد أرصدته
                    {Number(refundReport.total_deleted_models ?? 0) > 0
                      ? ` (من إجمالي ${toLatinDigits(refundReport.total_deleted_models)} موديل محذوف)`
                      : ''}
                  </p>
                  {(refundReport.refunded_models || []).map((m: any) => (
                    <div
                      key={m.model_id || m.model_code}
                      className="border border-slate-200 dark:border-[#3c4043] rounded-lg p-2 space-y-0.5"
                    >
                      <p className="text-[11px] font-black text-slate-800 dark:text-[#e3e3e3]">{m.model_code}</p>
                      {(m.fabric_details || []).map((f: any) => (
                        <p
                          key={`fab-${m.model_code}-${f.color_id}`}
                          className="text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                        >
                          قماش: {f.fabric_name} ({f.color_code}) +{toLatinDigits(f.quantity)} {f.unit}
                        </p>
                      ))}
                      {(m.accessory_details || []).map((a: any) => (
                        <p
                          key={`acc-${m.model_code}-${a.accessory_id}`}
                          className="text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                        >
                          إكسسوار: {a.accessory_name} ({a.accessory_code}) +{toLatinDigits(a.quantity)} {a.unit}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={handleRefundDeletedInventory}
                disabled={refundBusy}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-md transition disabled:opacity-60 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>
                  {refundBusy
                    ? 'جارٍ الفحص والاسترداد...'
                    : '↩️ فحص واسترداد خامات الموديلات المحذوفة سابقاً'}
                </span>
              </button>
            </div>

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
      {activeTab === 'users' && hasUsersPerm && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>إدارة حسابات الموظفين والصلاحيات</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                إنشاء وتعديل حسابات العاملين وتعيين الأدوار وتخصيص أي صلاحية لأي مستخدم
              </p>
            </div>

            {hasRolesPerm && (
              <button
                onClick={() => setActiveTab('roles')}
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
            className="bg-slate-50 dark:bg-slate-800/70 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-4"
          >
            <h4 className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>إضافة مستخدم جديد</span>
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">اسم الموظف</label>
                <input
                  type="text"
                  required
                  value={realName}
                  onChange={(e) => setRealName(e.target.value)}
                  placeholder="مثال: يوسف حسام"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">اسم المستخدم</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Username"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">كلمة المرور</label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  الدور والصلاحية المخصصة
                </label>
                <select
                  value={selectedRoleId}
                  onChange={(e) => setSelectedRoleId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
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
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    نطاق الرؤية والتحكم
                  </label>
                  <select
                    value={newUserRank}
                    onChange={(e) => setNewUserRank(Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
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
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-800 text-center">
                <tr>
                  <th className="px-4 py-3 text-start">الاسم</th>
                  <th className="px-4 py-3">اسم المستخدم</th>
                  <th className="px-4 py-3">الدور / الصلاحية</th>
                  {currentUserRank !== 3 && <th className="px-4 py-3">نطاق الرؤية</th>}
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-center">
                {visibleUsers.length > 0 ? (
                  visibleUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/60">
                      <td className="px-4 py-3.5 font-bold text-slate-900 dark:text-slate-100 text-start flex items-center gap-2">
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

                      <td className="px-4 py-3.5 text-slate-500 dark:text-slate-400 font-mono">@{u.username}</td>

                      <td className="px-4 py-3.5">
                        <span className="px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold text-xs border border-slate-200 dark:border-slate-800">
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
      {activeTab === 'sizes_suppliers' && hasSizesOrSuppliersPerm && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* 1. Size Categories Definition */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-base font-extrabold text-blue-600 dark:text-blue-400 mb-4 flex items-center gap-2">
                <Ruler className="w-5 h-5" />
                <span>📏 تعريف فئات المقاسات</span>
              </h3>

              {canManageSizes() && (
                <form
                  onSubmit={handleAddSize}
                  className="space-y-3 mb-6 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800"
                >
                  <div>
                    <input
                      type="text"
                      required
                      value={sizeName}
                      onChange={(e) => setSizeName(e.target.value)}
                      placeholder="اسم الفئة (مثال: بيبي، وسط، شبابي، رجالي)"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      required
                      value={sizeValues}
                      onChange={(e) => setSizeValues(e.target.value)}
                      placeholder="المقاسات (مثال: 2, 3, 4, 5 أو S, M, L, XL)"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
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

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs text-center">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5 text-start">الفئة</th>
                      <th className="px-4 py-2.5">المقاسات الداخلية</th>
                      {canManageSizes() && <th className="px-4 py-2.5">إجراءات</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sizeDefs.map((s) => {
                      const isEditing = editingSizeId === s.id;
                      return (
                        <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                          <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-slate-100 text-start">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSizeName}
                                onChange={(e) => setEditSizeName(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800/60 text-xs font-bold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                                className="w-full px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800/60 text-xs font-bold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                              />
                            ) : (
                              <div className="flex items-center justify-center gap-1 flex-wrap">
                                {s.values.split(',').map((val, idx) => (
                                  <span
                                    key={idx}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold text-[11px]"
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
                                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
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
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 mb-4 flex items-center gap-2">
                <Building2 className="w-5 h-5" />
                <span>🏢 الموردين وشركات الغزل والإكسسوار</span>
              </h3>

              {canManageSuppliers() && (
                <form
                  onSubmit={handleAddSupplier}
                  className="space-y-3 mb-6 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800"
                >
                  <div>
                    <input
                      type="text"
                      required
                      value={supName}
                      onChange={(e) => setSupName(e.target.value)}
                      placeholder="اسم المورد أو شركة الغزل أو مستودع الإكسسوار"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={supPhone}
                      onChange={(e) => setSupPhone(e.target.value)}
                      placeholder="رقم الهاتف للتواصل أو الواتساب"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <input
                      type="url"
                      value={supGroupLink}
                      onChange={(e) => setSupGroupLink(e.target.value)}
                      placeholder="رابط جروب الواتساب (اختياري) - https://chat.whatsapp.com/..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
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

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5">اسم المورد</th>
                      <th className="px-4 py-2.5">رقم الهاتف</th>
                      <th className="px-4 py-2.5">رابط جروب الواتساب</th>
                      {canManageSuppliers() && <th className="px-4 py-2.5 text-center">إجراءات</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {suppliers.map((sup) => {
                      const isEditing = editingSupId === sup.id;
                      return (
                        <tr key={sup.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                          <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-slate-100">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSupName}
                                onChange={(e) => setEditSupName(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-bold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                              />
                            ) : (
                              sup.name
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-slate-300 font-mono">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editSupPhone}
                                onChange={(e) => setEditSupPhone(e.target.value)}
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-mono text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                              />
                            ) : (
                              sup.phone || '-'
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-slate-300 font-mono text-[11px] max-w-[220px] truncate">
                            {isEditing ? (
                              <input
                                type="url"
                                value={editSupGroupLink}
                                onChange={(e) => setEditSupGroupLink(e.target.value)}
                                placeholder="https://chat.whatsapp.com/..."
                                className="w-full px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/60 text-xs font-mono text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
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
          <div className="md:col-span-2 bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs">
            <h3 className="text-base font-extrabold text-purple-600 dark:text-purple-400 mb-4 flex items-center gap-2">
              <Factory className="w-5 h-5" />
              <span>🏭 الورش والمطابع الخارجية</span>
            </h3>

            {canManageSuppliers() && (
              <form
                onSubmit={handleAddWorkshop}
                className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-6 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800"
              >
                <input
                  type="text"
                  required
                  value={wrkName}
                  onChange={(e) => setWrkName(e.target.value)}
                  placeholder="اسم الورشة أو المطبعة"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
                <input
                  type="text"
                  value={wrkPhone}
                  onChange={(e) => setWrkPhone(e.target.value)}
                  placeholder="رقم الهاتف / الواتساب"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
                <input
                  type="url"
                  value={wrkGroupLink}
                  onChange={(e) => setWrkGroupLink(e.target.value)}
                  placeholder="رابط جروب الواتساب (اختياري) - https://chat.whatsapp.com/..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
                <input
                  type="text"
                  value={wrkNotes}
                  onChange={(e) => setWrkNotes(e.target.value)}
                  placeholder="ملاحظات (اختياري)"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs focus:ring-2 focus:ring-purple-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
                />
                <div className="md:col-span-2">
                  <div className="text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                    تخصص الورشة (اختر واحداً أو أكثر)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {WORKSHOP_TYPE_KEYS.map((key) => (
                      <label
                        key={key}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-bold cursor-pointer transition ${
                          wrkTypes.includes(key)
                            ? 'bg-purple-600 text-white border-purple-600'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-purple-400 dark:hover:border-purple-700'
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

            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs text-start">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">اسم الورشة / المطبعة</th>
                    <th className="px-4 py-2.5">التخصصات</th>
                    <th className="px-4 py-2.5">رقم الهاتف</th>
                    <th className="px-4 py-2.5">رابط جروب الواتساب</th>
                    <th className="px-4 py-2.5">ملاحظات</th>
                    {canManageSuppliers() && <th className="px-4 py-2.5 text-center">إجراءات</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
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
                      <tr key={wrk.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60 align-top">
                        <td className="px-4 py-3 font-extrabold text-slate-900 dark:text-slate-100">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkName}
                              onChange={(e) => setEditWrkName(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-bold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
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
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 font-mono">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkPhone}
                              onChange={(e) => setEditWrkPhone(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-mono text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                            />
                          ) : (
                            wrk.phone || '-'
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 font-mono text-[11px] max-w-[220px] truncate">
                          {isEditing ? (
                            <input
                              type="url"
                              value={editWrkGroupLink}
                              onChange={(e) => setEditWrkGroupLink(e.target.value)}
                              placeholder="https://chat.whatsapp.com/..."
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs font-mono text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                        <td className="px-4 py-3 text-slate-500 dark:text-slate-400 max-w-[180px] truncate">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editWrkNotes}
                              onChange={(e) => setEditWrkNotes(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800/60 text-xs text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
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
                                    className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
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
      {activeTab === 'nav_customization' && hasNavCustomizePerm && (
        <form
          onSubmit={handleSaveNavigationPreferences}
          className="space-y-6 animate-in fade-in duration-150"
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
                  <Palette className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                    🎨 تخصيص التنقل والواجهة
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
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
              <label className="block text-xs font-black text-slate-800 dark:text-slate-100">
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
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center ${
                          navModeDraft === 'sidebar'
                            ? 'bg-violet-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <PanelLeft className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="block text-sm font-black text-slate-900 dark:text-slate-100">
                          القائمة الجانبية الكلاسيكية (Sidebar)
                        </span>
                        <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                          الشريط الجانبي القابل للطي مع القوائم المنسدلة
                        </span>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center border shrink-0 ${
                        navModeDraft === 'sidebar'
                          ? 'bg-violet-600 border-violet-600 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  {/* Mini Visual Wireframe Preview */}
                  <div className="w-full h-24 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-800 p-2 flex gap-2 overflow-hidden">
                    <div className="w-16 h-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-1.5 flex flex-col gap-1.5 shrink-0">
                      <div className="h-2.5 w-10 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                      <div className="h-2 w-full rounded-full bg-blue-500/80" />
                      <div className="h-1.5 w-9 rounded-full bg-slate-200 dark:bg-slate-700" />
                      <div className="h-1.5 w-11 rounded-full bg-slate-200 dark:bg-slate-700" />
                      <div className="h-1.5 w-8 rounded-full bg-slate-200 dark:bg-slate-700" />
                    </div>
                    <div className="flex-1 h-full rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/60 dark:border-slate-800 p-2 flex flex-col gap-1.5">
                      <div className="h-2.5 w-24 rounded-full bg-slate-300 dark:bg-slate-600" />
                      <div className="grid grid-cols-3 gap-1.5 flex-1">
                        <div className="rounded-lg bg-slate-200/70 dark:bg-slate-700" />
                        <div className="rounded-lg bg-slate-200/70 dark:bg-slate-700" />
                        <div className="rounded-lg bg-slate-200/70 dark:bg-slate-700" />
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
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center ${
                          navModeDraft === 'cards'
                            ? 'bg-violet-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <LayoutGrid className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="block text-sm font-black text-slate-900 dark:text-slate-100">
                          وضع كروت التنقل (Cards Launcher)
                        </span>
                        <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                          شريط أدوات رفيع + صفحة كروت قابلة للترتيب والتخصيص بالسحب والإفلات
                        </span>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center border shrink-0 ${
                        navModeDraft === 'cards'
                          ? 'bg-violet-600 border-violet-600 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  {/* Mini Visual Wireframe Preview */}
                  <div className="w-full h-24 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-800 p-2 flex gap-2 overflow-hidden">
                    <div className="w-7 h-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 py-1.5 flex flex-col items-center gap-1.5 shrink-0">
                      <div className="w-3.5 h-3.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                      <div className="w-3.5 h-3.5 rounded-full bg-blue-500" />
                      <div className="w-3.5 h-3.5 rounded-md bg-violet-600" />
                    </div>
                    <div className="flex-1 h-full rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/60 dark:border-slate-800 p-2 grid grid-cols-4 gap-1.5">
                      <div className="rounded-lg bg-blue-100 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60" />
                      <div className="rounded-lg bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60" />
                      <div className="rounded-lg bg-amber-100 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60" />
                      <div className="rounded-lg bg-purple-100 dark:bg-purple-950/50 border border-purple-200 dark:border-purple-800/60" />
                      <div className="rounded-lg bg-rose-100 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60" />
                      <div className="rounded-lg bg-indigo-100 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60" />
                      <div className="rounded-lg bg-teal-100 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800/60" />
                      <div className="rounded-lg bg-slate-200/80 dark:bg-slate-700 border border-slate-300 dark:border-slate-700" />
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* 2. Accordion Mode Switch */}
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                  2. فتح مجموعة واحدة فقط في المرة داخل القائمة الجانبية (Accordion Mode)
                </p>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 leading-relaxed">
                  عند التفعيل (الافتراضي)، فتح أي مجموعة مثل المخازن أو متابعة الإنتاج أو الموارد البشرية يغلق تلقائياً المجموعات الأخرى لمنع طول القائمة. عند التعطيل يمكنك فتح أكثر من مجموعة معاً.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={accordionModeDraft}
                onClick={() => setAccordionModeDraft((v) => !v)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  accordionModeDraft ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-600'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                    accordionModeDraft ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* 3. Save Button */}
            <div className="pt-2 flex flex-wrap items-center justify-end gap-3">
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
      {activeTab === 'search_shortcuts' && (
        <div className="space-y-5">
          <div className="bg-gradient-to-l from-indigo-600 to-indigo-700 dark:from-indigo-700 dark:to-indigo-900 text-white rounded-3xl p-6 shadow-md flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-[11px] font-black">
                <Search className="w-3.5 h-3.5" />
                <span>البحث الشامل السريع (Command Palette)</span>
              </div>
              <h3 className="text-lg sm:text-xl font-black">
                دليل البحث السريع والاختصارات في النظام
              </h3>
              <p className="text-xs text-indigo-100 leading-relaxed">
                تنقّل بين جميع صفحات المصنع وافتح أي موديل أو فاتورة أو موظف أو خامة في أقل من ثانية واحدة
                باستخدام لوحة المفاتيح فقط — مع احترام كامل لصلاحيات كل مستخدم دون أي تسريب للبيانات.
              </p>
            </div>

            {onOpenGlobalSearch && (
              <button
                type="button"
                onClick={onOpenGlobalSearch}
                className="shrink-0 inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-black text-xs sm:text-sm shadow-md transition cursor-pointer"
              >
                <span>🚀 جرّب البحث السريع الآن</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Keyboard Shortcuts Card */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Keyboard className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">اختصارات لوحة المفاتيح</h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">تعمل من أي صفحة داخل النظام فوراً</p>
                </div>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                  <span className="font-bold text-slate-700 dark:text-slate-200">فتح أو إغلاق نافذة البحث السريع (Mac)</span>
                  <div className="flex items-center gap-1 font-mono" dir="ltr">
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">Cmd</kbd>
                    <span className="text-slate-400">+</span>
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">K</kbd>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                  <span className="font-bold text-slate-700 dark:text-slate-200">فتح أو إغلاق نافذة البحث السريع (Windows / Linux)</span>
                  <div className="flex items-center gap-1 font-mono" dir="ltr">
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">Ctrl</kbd>
                    <span className="text-slate-400">+</span>
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">K</kbd>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                  <span className="font-bold text-slate-700 dark:text-slate-200">التنقل بين النتائج لأعلى ولأسفل</span>
                  <div className="flex items-center gap-1 font-mono" dir="ltr">
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">↑</kbd>
                    <kbd className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">↓</kbd>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                  <span className="font-bold text-slate-700 dark:text-slate-200">فتح النتيجة المحددة فوراً</span>
                  <kbd className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">
                    Enter
                  </kbd>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                  <span className="font-bold text-slate-700 dark:text-slate-200">إغلاق نافذة البحث والعودة لعملك</span>
                  <kbd className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono font-black text-[11px] text-slate-800 dark:text-slate-100 shadow-2xs">
                    Esc
                  </kbd>
                </div>
              </div>
            </div>

            {/* What You Can Search + Permissions Card */}
            <div className="space-y-4">
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <Search className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">أمثلة لما يمكنك البحث عنه</h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">نتائج الصفحات فورية (0ms) والسجلات الحية تلقائياً</p>
                  </div>
                </div>

                <ul className="space-y-2 text-xs text-slate-700 dark:text-slate-200">
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                    <strong className="text-slate-900 dark:text-slate-100">• صفحات النظام المصرح بها:</strong> اكتب «الدست»، «الفواتير»، «المرتبات»، «المخزن التام»، «المطابع»، أو «المكن».
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                    <strong className="text-slate-900 dark:text-slate-100">• الموديلات:</strong> ابحث بكود الموديل (مثل <span className="font-mono font-bold">MOD-101</span>) أو المصنع أو الوصف لفتحه مباشرة.
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                    <strong className="text-slate-900 dark:text-slate-100">• الموظفون (HR):</strong> ابحث باسم الموظف أو كود البصمة (مثل <span className="font-mono font-bold">1042</span>).
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                    <strong className="text-slate-900 dark:text-slate-100">• العملاء والفواتير:</strong> ابحث باسم العميل أو رقم الفاتورة (مثل <span className="font-mono font-bold">1005</span>).
                  </li>
                  <li className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                    <strong className="text-slate-900 dark:text-slate-100">• الأقمشة والإكسسوارات:</strong> ابحث باسم القماش، كود اللون، أو كود الإكسسوار.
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

      {/* Standalone Edit User Permissions & Password Modal */}
      {selectedUserForModal && (
        <EditUserModal
          user={selectedUserForModal}
          onClose={() => setSelectedUserForModal(null)}
          onSave={(userId, permissions, newPassword, newRole, roleId, newRank, delegatablePermissions) => {
            updateUserPermissionsAndPassword(
              userId,
              permissions,
              newPassword,
              newRole,
              roleId,
              newRank,
              delegatablePermissions
            );
            setSelectedUserForModal(null);
          }}
        />
      )}
    </div>
  );
};