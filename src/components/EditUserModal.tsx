import React, { useState } from 'react';
import { User, UserPermissions, RolePermissions, SystemSectionKey } from '../types';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  DEFAULT_PERMISSIONS
} from './RoleManagementSection';
import { PermissionsMatrixEditor } from './PermissionsMatrixEditor';
import { UserAvatar } from './UserAvatar';
import { NotificationPermissionsMatrixEditor } from './NotificationPermissionsMatrixEditor';
import {
  ALL_NOTIFICATION_PERMISSION_KEYS,
  NotificationPermissionKey,
  NotificationPermissionsMap,
  countEnabledNotifications,
  deriveDefaultNotificationsFromRolePerms,
  normalizeNotificationPermissions
} from '../utils/notificationPermissionsCatalog';
import { toLatinDigits } from '../utils/latinDigits';
import {
  X,
  Eye,
  EyeOff,
  Check,
  ShieldCheck,
  Bell
} from 'lucide-react';

interface EditUserModalProps {
  user: User;
  onClose: () => void;
  onSave: (
    userId: string,
    permissions: UserPermissions,
    newPassword?: string,
    newRole?: string,
    roleId?: string,
    newRank?: number,
    delegatablePermissions?: string[],
    customNotificationPermissions?: Partial<Record<NotificationPermissionKey, boolean>> | null
  ) => void;
}

export const EditUserModal: React.FC<EditUserModalProps> = ({ user, onClose, onSave }) => {
  useModalBackHandler(true, onClose);
  const {
    roles,
    visibleRankOptions,
    visibleRankLevels,
    currentUserRank,
    canDelegatePermission,
    hasSpecificPermission,
    isRoleAssignable
  } = useApp();
  const [selectedRoleId, setSelectedRoleId] = useState<string>(user.role_id || '');
  const [roleName, setRoleName] = useState<string>(user.role);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // الصلاحيات التي يحق لهذا المستخدم منحها/توريثها للغير (🔒 شخصية / 🔑 قابلة للتفويض).
  const [delegatablePerms, setDelegatablePerms] = useState<string[]>(
    () => [...(user.delegatable_permissions || [])]
  );

  const rankOptions = visibleRankOptions();
  // الأدوار القابلة للإسناد: مستويات أقل من مستوى المستخدم الحالي فقط،
  // ولا يُعرض دور يحمل صلاحيات لا يملك المدير حق تفويضها (منع تصعيد الصلاحيات).
  const assignableRoles = roles.filter((r) => {
    const roleRank = Number(r.rank_level ?? 3);
    return (
      roleRank !== 0 &&
      visibleRankLevels().includes(roleRank as 0 | 1 | 2 | 3) &&
      isRoleAssignable(r)
    );
  });
  // لا يُعرض اختيار النطاق إلا لمن يملك أكثر من خيار واحد (رتبة 3 و2 يُثبتان على العام).
  const canChooseRank = currentUserRank !== 3 && rankOptions.length > 1;
  const forcedRankLevel = Number(rankOptions[rankOptions.length - 1]?.value ?? 3);
  const [rankLevel, setRankLevel] = useState<number>(() => {
    const allowed = visibleRankOptions().map((opt) => Number(opt.value));
    const current = Number(user.rank_level ?? 3);
    return allowed.includes(current) ? current : allowed[allowed.length - 1] ?? 3;
  });

  const isSudoUser = user.username?.toLowerCase() === 'sudo' || Boolean(user.is_sudo);

  // Selected role object
  const currentRoleObj = roles.find((r) => r.id === selectedRoleId || r.name === roleName);

  // Compute initial effective permissions combining the user's role + user.permissions overrides
  const [customPerms, setCustomPerms] = useState<Record<string, any>>(() => {
    const base = {
      ...DEFAULT_PERMISSIONS,
      ...(currentRoleObj?.permissions || {}),
      ...(user.permissions || {})
    };
    return base;
  });

  // Granular Notification Subscriptions state (inherit role automatically vs per-employee override)
  const [editorTab, setEditorTab] = useState<'permissions' | 'notifications'>('permissions');
  const hasInitialCustomNotifs = Boolean(
    user.custom_notification_permissions &&
      typeof user.custom_notification_permissions === 'object' &&
      Object.keys(user.custom_notification_permissions).length > 0
  );
  const [inheritRoleNotifs, setInheritRoleNotifs] = useState<boolean>(!hasInitialCustomNotifs);

  const resolveRoleNotificationMap = (roleObj?: typeof currentRoleObj): NotificationPermissionsMap => {
    if (
      roleObj?.notification_permissions &&
      typeof roleObj.notification_permissions === 'object' &&
      ALL_NOTIFICATION_PERMISSION_KEYS.some((k) => k in (roleObj.notification_permissions as any))
    ) {
      return normalizeNotificationPermissions(roleObj.notification_permissions);
    }
    return deriveDefaultNotificationsFromRolePerms(roleObj?.permissions || customPerms);
  };

  const [notifPerms, setNotifPerms] = useState<NotificationPermissionsMap>(() => {
    const roleBase = resolveRoleNotificationMap(currentRoleObj);
    if (hasInitialCustomNotifs && user.custom_notification_permissions) {
      return normalizeNotificationPermissions({
        ...roleBase,
        ...user.custom_notification_permissions
      });
    }
    if (user.effective_notification_permissions) {
      return normalizeNotificationPermissions(user.effective_notification_permissions);
    }
    return roleBase;
  });

  const handleRoleChange = (roleId: string) => {
    setSelectedRoleId(roleId);
    const matched = assignableRoles.find((r) => r.id === roleId);
    if (matched) {
      setRoleName(matched.name);
      setCustomPerms({
        ...DEFAULT_PERMISSIONS,
        ...matched.permissions
      });
      if (inheritRoleNotifs) {
        setNotifPerms(resolveRoleNotificationMap(matched));
      }
    }
  };

  // تظهر الصلاحية للمدير إذا كان يملكها، أو كان الحساب يملكها أصلاً (ليتمكن من سحبها).
  const isPermissionVisible = (permKey: string): boolean =>
    hasSpecificPermission(permKey) || Boolean((customPerms as any)[permKey]);

  const togglePermKey = (key: string) => {
    setCustomPerms((prev) => {
      const enabling = !prev[key];
      // لا يمكن منح صلاحية لا يملكها المدير الحالي.
      if (enabling && !hasSpecificPermission(key)) return prev;
      const next = { ...prev, [key]: !prev[key] };
      if (key.endsWith('_edit') && next[key]) {
        const viewKey = key.replace('_edit', '_view');
        next[viewKey] = true;
      }
      if (key.endsWith('_view') && !next[key]) {
        const editKey = key.replace('_view', '_edit');
        next[editKey] = false;
      }
      if ((key === 'edit_header_settings' || key === 'edit_message_templates') && next[key]) {
        next.view_global_settings = true;
      }
      if (key === 'edit_fabric_prices' && next[key]) next.view_fabric_prices = true;
      if (key === 'edit_accessory_prices' && next[key]) next.view_accessory_prices = true;
      if (key === 'edit_printing_prices' && next[key]) next.view_printing_prices = true;
      if (key === 'edit_sewing_prices' && next[key]) next.view_sewing_prices = true;
      if (key === 'edit_assembly_prices' && next[key]) next.view_assembly_prices = true;
      if (key === 'view_fabric_prices' && !next[key]) next.edit_fabric_prices = false;
      if (key === 'view_accessory_prices' && !next[key]) next.edit_accessory_prices = false;
      if (key === 'view_printing_prices' && !next[key]) next.edit_printing_prices = false;
      if (key === 'view_sewing_prices' && !next[key]) next.edit_sewing_prices = false;
      if (key === 'view_assembly_prices' && !next[key]) next.edit_assembly_prices = false;
      return next;
    });
  };

  const handleToggleSectionPair = (section: SystemSectionKey, mode: 'view' | 'edit') => {
    togglePermKey(`${section}_${mode}`);
  };

  const handleBulkSetGroup = (keys: (keyof RolePermissions)[], enabled: boolean) => {
    setCustomPerms((prev) => {
      const next = { ...prev };
      keys.forEach((key) => {
        if (enabled && (!hasSpecificPermission(String(key)) || !canDelegatePermission(String(key)))) {
          return;
        }
        next[String(key)] = enabled;
      });
      return next;
    });
  };

  const toggleDelegatable = (permKey: string) => {
    setDelegatablePerms((prev) =>
      prev.includes(permKey) ? prev.filter((key) => key !== permKey) : [...prev, permKey]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSudoUser) {
      onClose();
      return;
    }

    // لا يُحفظ في قائمة التفويض إلا ما يملكه الحساب فعلاً بعد التعديل.
    const delegatablePayload = Array.from(
      new Set(delegatablePerms.filter((key) => Boolean((customPerms as any)[key])))
    );

    // نخزّن الفروقات فقط عن الدور الوظيفي المختار حتى تسري أي تعديلات مستقبلية على الدور تلقائياً.
    let overridesPayload: Record<string, any> = customPerms;
    if (currentRoleObj) {
      const roleBase = {
        ...DEFAULT_PERMISSIONS,
        ...(currentRoleObj.permissions || {})
      } as Record<string, any>;
      overridesPayload = {};
      Object.entries(customPerms).forEach(([k, v]) => {
        if (Boolean(v) !== Boolean(roleBase[k])) {
          overridesPayload[k] = Boolean(v);
        }
      });
    }

    let customNotifPayload: Partial<Record<NotificationPermissionKey, boolean>> | null = null;
    if (!inheritRoleNotifs) {
      const roleBase = resolveRoleNotificationMap(currentRoleObj);
      const diff: Partial<Record<NotificationPermissionKey, boolean>> = {};
      ALL_NOTIFICATION_PERMISSION_KEYS.forEach((k) => {
        if (Boolean(notifPerms[k]) !== Boolean(roleBase[k])) {
          diff[k] = Boolean(notifPerms[k]);
        }
      });
      customNotifPayload = Object.keys(diff).length > 0 ? diff : normalizeNotificationPermissions(notifPerms);
    }

    onSave(
      user.id,
      overridesPayload as UserPermissions,
      password || undefined,
      roleName,
      selectedRoleId || undefined,
      canChooseRank ? rankLevel : forcedRankLevel,
      delegatablePayload,
      customNotifPayload
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl shadow-2xl border border-slate-200 dark:border-[#3c4043] w-[95vw] sm:w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 dark:border-[#3c4043] flex items-start sm:items-center justify-between gap-2 bg-slate-50 dark:bg-[#28292c]/80 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <UserAvatar
              src={user.avatar}
              name={user.real_name}
              username={user.username}
              sizeClass="w-10 h-10 text-sm"
              roundedClass="rounded-2xl"
              fallbackClassName="bg-indigo-600 text-white font-bold shadow-xs"
              imgClassName="border border-slate-200 dark:border-[#3c4043] shadow-xs bg-white dark:bg-[#1e1f20]"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 dark:text-[#e3e3e3] text-sm sm:text-base break-words">
                  تعديل صلاحيات الموظف: {user.real_name || user.username}
                </h3>
              </div>
              <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                اسم المستخدم: <span className="font-mono text-slate-700 dark:text-[#e3e3e3]">@{user.username}</span> • يمكنك تخصيص أي صلاحية مباشرة لهذا المستخدم
              </p>
              {user.created_by_name && (
                <p className="text-[11px] text-slate-400 mt-0.5">
                  أُنشئ بواسطة:{' '}
                  <span className="font-bold text-slate-600 dark:text-[#c4c7c5]">{user.created_by_name}</span>
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-500 dark:text-[#9aa0a6] transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 sm:space-y-6">
          {/* Password update section */}
          <div className="bg-slate-50 dark:bg-[#28292c]/80 p-4 rounded-2xl border border-slate-200/80 dark:border-[#3c4043] space-y-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
              تغيير كلمة المرور (اترك الحقل فارغاً إذا كنت لا ترغب في التغيير)
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="أدخل كلمة مرور جديدة..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden pe-10 bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute end-3 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Legend: 🔒 personal only / 🔑 delegatable */}
          <div className="flex flex-col gap-1 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold text-amber-900 dark:text-amber-200">
            <span>
              🔒 شخصية فقط (لا يمكن منحها للغير) &nbsp;|&nbsp; 🔑 قابلة للتفويض والوراثة لمن هم أدنى.
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-[10px] font-black">
              <span className="px-2 py-0.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300">
                🔒 رؤية
              </span>
              <span className="font-bold text-amber-800 dark:text-amber-300">= تفويض الرؤية والمشاهدة</span>
              <span className="text-amber-300 dark:text-amber-700">|</span>
              <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300">
                🔒 تعديل
              </span>
              <span className="font-bold text-amber-800 dark:text-amber-300">= تفويض التعديل والحفظ</span>
            </span>
          </div>

          {/* Dynamic Role Selection */}
          <div className="space-y-3">
            <label className="block text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
              1. اختيار الدور الوظيفي الأساسي (يحمل حزمة صلاحيات افتراضية قابلة للتخصيص أدناه):
            </label>
            <select
              value={selectedRoleId}
              onChange={(e) => handleRoleChange(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-hidden bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
            >
              <option value="">-- اختر دوراً من الأدوار المتاحة --</option>
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.description ? `(${r.description})` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Strict hierarchical rank (hidden from rank-3 viewers) */}
          {canChooseRank && (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                نطاق الرؤية والتحكم للمستخدم:
              </label>
              <select
                value={rankLevel}
                onChange={(e) => setRankLevel(Number(e.target.value))}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold focus:ring-2 focus:ring-purple-500 focus:outline-hidden bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
              >
                {rankOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} — {opt.description}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                يحدد هذا النطاق ما يمكن للمستخدم رؤيته وإدارته داخل النظام.
              </p>
            </div>
          )}

          {/* Direct User Permission & Notification Customization with Segmented Switcher */}
          <div className="space-y-3">
            <label className="block text-xs font-extrabold text-slate-800 dark:text-[#e3e3e3]">
              2. تخصيص صلاحيات وإشعارات هذا الموظف:
            </label>

            <div className="bg-slate-100 dark:bg-[#28292c] p-1.5 rounded-2xl border border-slate-200 dark:border-[#3c4043] grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setEditorTab('permissions')}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-black transition cursor-pointer ${
                  editorTab === 'permissions'
                    ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] shadow-xs border border-slate-200 dark:border-[#3c4043]'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>🛡️ الصلاحيات</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8]">
                  {toLatinDigits(87)}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setEditorTab('notifications')}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-black transition cursor-pointer ${
                  editorTab === 'notifications'
                    ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] shadow-xs border border-slate-200 dark:border-[#3c4043]'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                <Bell className="w-4 h-4 shrink-0" />
                <span>🔔 الإشعارات</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8]">
                  {toLatinDigits(countEnabledNotifications(notifPerms))}/
                  {toLatinDigits(ALL_NOTIFICATION_PERMISSION_KEYS.length)}
                </span>
              </button>
            </div>

            {editorTab === 'permissions' ? (
              <PermissionsMatrixEditor
                permissions={customPerms}
                delegatable={delegatablePerms}
                isPermissionVisible={isPermissionVisible}
                canGrantPermission={(key) => hasSpecificPermission(key) && canDelegatePermission(key)}
                canDelegatePermission={canDelegatePermission}
                onToggleSectionPair={handleToggleSectionPair}
                onToggleBooleanPerm={(key) => togglePermKey(String(key))}
                onBulkSetGroup={handleBulkSetGroup}
                onToggleDelegatable={toggleDelegatable}
              />
            ) : (
              <div className="space-y-3">
                {/* Inheritance Mode Switch */}
                <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                      وراثة إشعارات الدور الوظيفي تلقائياً
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                      عند التفعيل يرث الموظف قنوات إشعارات دوره الوظيفي ({currentRoleObj?.name || roleName || 'الدور المختار'}) تلقائياً؛ وعند الإيقاف يمكنك تخصيص قنوات مستقلة لهذا الموظف فقط.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={inheritRoleNotifs}
                    onClick={() => {
                      const nextInherit = !inheritRoleNotifs;
                      setInheritRoleNotifs(nextInherit);
                      if (nextInherit) {
                        setNotifPerms(resolveRoleNotificationMap(currentRoleObj));
                      }
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                      inheritRoleNotifs
                        ? 'bg-indigo-600 dark:bg-[#8ab4f8] border-indigo-600 dark:border-[#8ab4f8]'
                        : 'bg-slate-200 dark:bg-[#323438] border-slate-300 dark:border-[#3c4043]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white dark:bg-[#131314] shadow-xs transition-transform ${
                        inheritRoleNotifs ? '-translate-x-5' : '-translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <NotificationPermissionsMatrixEditor
                  value={notifPerms}
                  onChange={(next) => {
                    if (inheritRoleNotifs) setInheritRoleNotifs(false);
                    setNotifPerms(next);
                  }}
                  linkedPermissions={customPerms}
                  disabled={inheritRoleNotifs}
                  helperNote={
                    inheritRoleNotifs
                      ? `هذا الموظف يرث حالياً قنوات إشعارات الدور الوظيفي (${currentRoleObj?.name || roleName || '—'}) تلقائياً. أوقف خيار الوراثة أعلاه للتخصيص الفردي.`
                      : 'وضع التخصيص الفردي مفعّل: التغييرات هنا تسري على هذا الموظف فقط وتتفوق على إعدادات دوره الوظيفي.'
                  }
                />
              </div>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="pt-4 border-t border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-end gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>حفظ وتطبيق الصلاحيات</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
