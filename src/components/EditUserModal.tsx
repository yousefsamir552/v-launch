import React, { useState } from 'react';
import { User, UserPermissions, RolePermissions, HR_SECTION_PERM_MAP } from '../types';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  SYSTEM_SECTIONS,
  NOTES_PERMISSIONS_LIST,
  ADMIN_AND_SETTINGS_PERMISSIONS_LIST,
  HR_PERMISSIONS_LIST,
  READINESS_PERMISSIONS_LIST,
  DEFAULT_PERMISSIONS,
  DelegationBadge
} from './RoleManagementSection';
import {
  X,
  ShieldCheck,
  Eye,
  EyeOff,
  Check,
  FileText,
  Settings,
  Coins,
  Sliders,
  Users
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
    delegatablePermissions?: string[]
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

  const handleRoleChange = (roleId: string) => {
    setSelectedRoleId(roleId);
    const matched = assignableRoles.find((r) => r.id === roleId);
    if (matched) {
      setRoleName(matched.name);
      setCustomPerms({
        ...DEFAULT_PERMISSIONS,
        ...matched.permissions
      });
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

    onSave(
      user.id,
      overridesPayload as UserPermissions,
      password || undefined,
      roleName,
      selectedRoleId || undefined,
      canChooseRank ? rankLevel : forcedRankLevel,
      delegatablePayload
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 w-[95vw] sm:w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 dark:border-slate-800 flex items-start sm:items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/70 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-bold text-sm shadow-xs shrink-0">
              {user.real_name ? user.real_name[0] : 'U'}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm sm:text-base break-words">
                  تعديل صلاحيات الموظف: {user.real_name || user.username}
                </h3>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اسم المستخدم: <span className="font-mono text-slate-700 dark:text-slate-200">@{user.username}</span> • يمكنك تخصيص أي صلاحية مباشرة لهذا المستخدم
              </p>
              {user.created_by_name && (
                <p className="text-[11px] text-slate-400 mt-0.5">
                  أُنشئ بواسطة:{' '}
                  <span className="font-bold text-slate-600 dark:text-slate-300">{user.created_by_name}</span>
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400 transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 sm:space-y-6">
          {/* Password update section */}
          <div className="bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
              تغيير كلمة المرور (اترك الحقل فارغاً إذا كنت لا ترغب في التغيير)
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="أدخل كلمة مرور جديدة..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden pe-10 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute end-3 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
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
            <label className="block text-xs font-bold text-slate-800 dark:text-slate-100">
              1. اختيار الدور الوظيفي الأساسي (يحمل حزمة صلاحيات افتراضية قابلة للتخصيص أدناه):
            </label>
            <select
              value={selectedRoleId}
              onChange={(e) => handleRoleChange(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-hidden bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100"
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
              <label className="block text-xs font-bold text-slate-800 dark:text-slate-100">
                نطاق الرؤية والتحكم للمستخدم:
              </label>
              <select
                value={rankLevel}
                onChange={(e) => setRankLevel(Number(e.target.value))}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold focus:ring-2 focus:ring-purple-500 focus:outline-hidden bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100"
              >
                {rankOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} — {opt.description}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                يحدد هذا النطاق ما يمكن للمستخدم رؤيته وإدارته داخل النظام.
              </p>
            </div>
          )}

          {/* Direct User Permission Customization (Task 2, 3, 4) */}
          <div className="space-y-5">
            {/* Section Access */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-slate-100">
                <Sliders className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>2. تخصيص صلاحيات الأقسام لهذا المستخدم:</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {SYSTEM_SECTIONS.filter(
                  (sec) =>
                    isPermissionVisible(`${sec.key}_view`) ||
                    isPermissionVisible(`${sec.key}_edit`)
                ).map((sec) => {
                  const viewKey = `${sec.key}_view`;
                  const editKey = `${sec.key}_edit`;
                  const hasView = Boolean(customPerms[viewKey]);
                  const hasEdit = Boolean(customPerms[editKey]);

                  return (
                    <div
                      key={sec.key}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
                    >
                      <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100 min-w-0">
                        <sec.icon className={`w-3.5 h-3.5 shrink-0 ${sec.color}`} />
                        <span className="truncate">{sec.label}</span>
                      </div>
                      <div className="flex items-start gap-1.5">
                        <div className="flex flex-col items-center gap-1">
                          <button
                            type="button"
                            onClick={() => togglePermKey(viewKey)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              hasView
                                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-300 dark:border-blue-800/60'
                                : 'bg-slate-50 dark:bg-slate-800/70 text-slate-400 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            عرض
                          </button>
                          <DelegationBadge
                            permKey={viewKey}
                            granted={hasView}
                            isDelegatable={delegatablePerms.includes(viewKey)}
                            canDelegate={canDelegatePermission(viewKey)}
                            onToggle={toggleDelegatable}
                            scope="view"
                            label="رؤية"
                          />
                        </div>
                        <div className="flex flex-col items-center gap-1">
                          <button
                            type="button"
                            onClick={() => togglePermKey(editKey)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              hasEdit
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800/60'
                                : 'bg-slate-50 dark:bg-slate-800/70 text-slate-400 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            تعديل
                          </button>
                          <DelegationBadge
                            permKey={editKey}
                            granted={hasEdit}
                            isDelegatable={delegatablePerms.includes(editKey)}
                            canDelegate={canDelegatePermission(editKey)}
                            onToggle={toggleDelegatable}
                            scope="edit"
                            label="تعديل"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Department Notes Permissions (Task 4) */}
            <div className="p-4 rounded-2xl bg-purple-50/60 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-purple-950 dark:text-purple-200">
                <FileText className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                <span>3. صلاحيات كتابة الملاحظات في الأقسام (مستقلة لكل قسم):</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {NOTES_PERMISSIONS_LIST.filter((np) => isPermissionVisible(String(np.key))).map((np) => (
                  <label
                    key={np.key}
                    className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-800/60 cursor-pointer hover:border-purple-400 dark:hover:border-purple-700 transition"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(customPerms[np.key])}
                      onChange={() => togglePermKey(np.key)}
                      className="w-4 h-4 text-purple-600 dark:text-purple-400 rounded-sm"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{np.label}</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">{np.description}</span>
                    </div>
                    <DelegationBadge
                      permKey={String(np.key)}
                      granted={Boolean(customPerms[np.key])}
                      isDelegatable={delegatablePerms.includes(String(np.key))}
                      canDelegate={canDelegatePermission(String(np.key))}
                      onToggle={toggleDelegatable}
                      tone="purple"
                    />
                  </label>
                ))}
              </div>
            </div>

            {/* Administrative & Global Settings Permissions (Tasks 2 & 3) */}
            <div className="p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-950 dark:text-indigo-200">
                <Settings className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>4. الصلاحيات الإدارية وإعدادات الموقع العامة (بما فيها إدارة الصلاحيات):</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {ADMIN_AND_SETTINGS_PERMISSIONS_LIST.filter((ap) => isPermissionVisible(String(ap.key))).map((ap) => (
                  <label
                    key={ap.key}
                    className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 cursor-pointer hover:border-indigo-400 dark:hover:border-indigo-700 transition"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(customPerms[ap.key])}
                      onChange={() => togglePermKey(ap.key)}
                      className="w-4 h-4 text-indigo-600 dark:text-indigo-400 rounded-sm"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{ap.label}</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">{ap.description}</span>
                    </div>
                    <DelegationBadge
                      permKey={String(ap.key)}
                      granted={Boolean(customPerms[ap.key])}
                      isDelegatable={delegatablePerms.includes(String(ap.key))}
                      canDelegate={canDelegatePermission(String(ap.key))}
                      onToggle={toggleDelegatable}
                      tone="indigo"
                    />
                  </label>
                ))}
              </div>
            </div>

            {/* Model Readiness per-stage permissions */}
            {READINESS_PERMISSIONS_LIST.some((rp) => isPermissionVisible(String(rp.permKey))) && (
              <div className="p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-950 dark:text-emerald-200">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>صلاحيات جاهزية الموديلات (مستقلة لكل مرحلة):</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {READINESS_PERMISSIONS_LIST.filter((rp) =>
                    isPermissionVisible(String(rp.permKey))
                  ).map((rp) => {
                    const permKey = String(rp.permKey);
                    return (
                      <label
                        key={rp.key}
                        className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/60 cursor-pointer hover:border-emerald-400 dark:hover:border-emerald-700 transition"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(customPerms[permKey])}
                          onChange={() => togglePermKey(permKey)}
                          className="w-4 h-4 text-emerald-600 dark:text-emerald-400 rounded-sm"
                        />
                        <div className="text-start flex-1">
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{rp.label}</span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">{rp.description}</span>
                        </div>
                        <DelegationBadge
                          permKey={permKey}
                          granted={Boolean(customPerms[permKey])}
                          isDelegatable={delegatablePerms.includes(permKey)}
                          canDelegate={canDelegatePermission(permKey)}
                          onToggle={toggleDelegatable}
                          tone="emerald"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* HR per-tab permissions */}
            <div className="p-4 rounded-2xl bg-rose-50/60 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-rose-950 dark:text-rose-200">
                <Users className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <span>صلاحيات تبويبات الموارد البشرية (مستقلة لكل تبويب):</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {HR_PERMISSIONS_LIST.filter((hp) => isPermissionVisible(String(hp.permKey))).map((hp) => {
                  const permKey = HR_SECTION_PERM_MAP[hp.key];
                  return (
                    <label
                      key={hp.key}
                      className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/60 cursor-pointer hover:border-rose-400 dark:hover:border-rose-700 transition"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(customPerms[permKey])}
                        onChange={() => togglePermKey(permKey)}
                        className="w-4 h-4 text-rose-600 dark:text-rose-400 rounded-sm"
                      />
                      <div className="text-start flex-1">
                        <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{hp.label}</span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">{hp.description}</span>
                      </div>
                      <DelegationBadge
                        permKey={String(permKey)}
                        granted={Boolean(customPerms[permKey])}
                        isDelegatable={delegatablePerms.includes(String(permKey))}
                        canDelegate={canDelegatePermission(String(permKey))}
                        onToggle={toggleDelegatable}
                        tone="rose"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Financial & Communication Permissions */}
            <div className="p-4 rounded-2xl bg-amber-50/60 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-amber-950 dark:text-amber-200">
                <Coins className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>5. الصلاحيات المالية والواتساب والمراسلات:</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { key: 'view_fabric_prices', label: 'رؤية أسعار القماش' },
                  { key: 'edit_fabric_prices', label: 'تعديل أسعار القماش' },
                  { key: 'view_accessory_prices', label: 'رؤية أسعار الإكسسوارات' },
                  { key: 'edit_accessory_prices', label: 'تعديل أسعار الإكسسوارات' },
                  { key: 'view_printing_prices', label: 'رؤية أسعار المطابع' },
                  { key: 'edit_printing_prices', label: 'تعديل أسعار المطابع' },
                  { key: 'view_sewing_prices', label: 'رؤية أسعار المكن والخياطة' },
                  { key: 'edit_sewing_prices', label: 'تعديل أسعار المكن والخياطة' },
                  { key: 'view_assembly_prices', label: 'رؤية أسعار الأسمبلي والأمبالاج' },
                  { key: 'edit_assembly_prices', label: 'تعديل أسعار الأسمبلي والأمبالاج' },
                  { key: 'send_whatsapp_requests', label: 'إرسال طلبات النواقص عبر الواتساب' },
                  { key: 'send_internal_messages', label: 'إرسال الرسائل والمراسلات الداخلية' }
                ].filter((fp) => isPermissionVisible(fp.key)).map((fp) => (
                  <label
                    key={fp.key}
                    className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 cursor-pointer hover:border-amber-400 dark:hover:border-amber-700 transition"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(customPerms[fp.key])}
                      onChange={() => togglePermKey(fp.key)}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm"
                    />
                    <span className="font-bold text-xs text-slate-900 dark:text-slate-100 flex-1">{fp.label}</span>
                    <DelegationBadge
                      permKey={fp.key}
                      granted={Boolean(customPerms[fp.key])}
                      isDelegatable={delegatablePerms.includes(fp.key)}
                      canDelegate={canDelegatePermission(fp.key)}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* Footer Buttons */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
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
