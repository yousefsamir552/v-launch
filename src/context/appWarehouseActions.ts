import { api, auditContextHeaders } from '../api/client';
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import {
  User,
  AuditLog,
  SizeDef,
  Supplier,
  Workshop,
  WorkshopType,
  Fabric,
  FabricColor,
  FabricIntendedPart,
  FABRIC_INTENDED_PART_LABELS,
  FabricTransaction,
  DesignModel,
  ModelRequirement,
  ModelAccessory,
  CuttingRecord,
  CuttingSpreadLayer,
  QCRecord,
  QCMatrixCellInput,
  QCStageType,
  GarmentPart,
  GarmentComposition,
  partsForComposition,
  DEFAULT_GARMENT_COMPOSITION,
  PART_ORDER,
  getPartLabel,
  PrintDispatch,
  DispatchStatus,
  CustomRole,
  SystemSectionKey,
  RolePermissions,
  HRSectionKey,
  HR_SECTION_KEYS,
  HR_SECTION_PERM_MAP,
  RankLevel,
  RankOption,
  GlobalSiteSettings,
  AccessoryType,
  AccessoryItem,
  AccessoryTransaction,
  AccessoryUnit,
  AccessoryUsageType,
  PurchaseRequest,
  PurchaseRequestCategory,
  ModelTimelineEvent,
  SewingDispatch,
  SewingDispatchStatus,
  AppNotification,
  InternalMessage,
  PackagingRequirement,
  PackagingStepKey,
  FinishingRecord,
  AssemblyStageRecord,
  AssemblyStageKey,
  PackagingMaterialRule,
  PackagingMaterialSizeRule,
  PackagingMaterialOperation,
  PartStage,
  PART_STAGE_LABELS,
  PART_STAGE_ORDER,
  MODEL_STATUS_TO_PART_STAGE,
  deriveStatusFromStages,
  SnoozeHours,
  SNOOZED_NOTIFICATIONS_STORAGE_KEY
} from '../types';
import { buildPackagingDemandMap } from '../utils/packagingMaterials';
import { finishedSetsOf, photographyOutstandingOf } from '../utils/completedModels';
import { exportCsv, exportZipCsv, datedFileName, CsvValue, CsvSheet } from '../utils/exportExcel';

/**
 * ربط مرحلة التنبيه بمفتاح الصلاحية المطلوبة لرؤيته.
 * التنبيهات لا تظهر إلا لمن يملك صلاحية القسم — حساب sudo يرى كل شيء.
 */
import { NOTIFICATION_STAGE_PERMISSION, FlashMessage, modelPartsOf, seedModelPartStages, patchModelPartStage, patchModelPartsStage, DEFAULT_GLOBAL_SETTINGS, DESIGN_STAGES, PRE_PRODUCTION_STAGES, auditHeadersForModel, AppInternalContext, makeIdempotentRequestId } from './appContextTypes';

export const buildWarehouseActions = (ctx: AppInternalContext) => {
  const {
    currentUser, setCurrentUser, setCurrentUserState, isLoadingState, setIsLoadingState, globalSettings, setGlobalSettings, roles, setRoles, users, setUsers, onlineUsers, setOnlineUsers, sizeDefs, setSizeDefs, suppliers, setSuppliers, workshops, setWorkshops, fabrics, setFabrics, fabricColorsRaw, setFabricColors, fabricColors, fabricTransactions, setFabricTransactions, models, setModels, requirements, setRequirements, accessories, setAccessories, accessoryTypes, setAccessoryTypes, accessoryItemsRaw, setAccessoryItems, accessoryItems, accessoryTransactions, setAccessoryTransactions, purchaseRequests, setPurchaseRequests, cuttingRecords, setCuttingRecords, qcRecords, setQcRecords, printDispatches, setPrintDispatches, sewingDispatches, setSewingDispatches, packagingRequirements, setPackagingRequirements, finishingRecords, setFinishingRecords, assemblyStageRecords, setAssemblyStageRecords, packagingMaterialRules, setPackagingMaterialRules, internalMessages, setInternalMessages, auditLogs, setAuditLogs, flashMessages, setFlashMessages, readNotificationIds, setReadNotificationIds, snoozedNotifications, setSnoozedNotifications, designModelIdsSet, removeFlashMessage, addFlashMessage, refreshState, login, logout, logAction, updateGlobalSettings, formatSupplierWhatsappMessage, openWhatsAppOrder, addModelTimelineEvent, addRole, updateRole, deleteRole, sendInternalMessage, markMessageRead, normalizePartKey, getModelParts, getModelColorList, getModelSizeList, getPackagingRequirement, getPartStages, isPackagingReady, getUserPermissionsObject, hasSpecificPermission, hasPermission, hasAssemblyPackagingAccess, canManagePermissions, canManageUsers, canManageSuppliers, canManageSizes, canViewAuditLogs, canViewGlobalSettings, canEditHeaderSettings, canEditMessageTemplates, canAccessSettings, isCurrentUserSudo, canAccessHRSection, canManageHR, currentUserRank, visibleRankLevels, visibleRankOptions, rankLabelFor, isRankVisibleToActor, clampRankToVisible, getEffectiveDelegatablePermissions, canDelegatePermission, getRoleEnabledPermissionKeys, isRoleAssignable, getCreatedDescendants, canAddDesignNotes, canAddCuttingNotes, canAddQCBeforePrintNotes, canAddQCAfterPrintNotes, canAddSewingNotes, canAddPrintingNotes, canViewFabricPrices, canEditFabricPrices, canViewAccessoryPrices, canEditAccessoryPrices, canViewPrintingPrices, canEditPrintingPrices, canViewPrintingCosts, canEditPrintingCosts, canViewSewingPrices, canEditSewingPrices, canViewAssemblyPrices, canEditAssemblyPrices, canSendWhatsApp, canSendMessages, addModelAccessory
  } = ctx;

  const addFabricOrColor = (data: {
    fabricId?: string;
    newFabricName?: string;
    unit?: 'توب' | 'كيلو' | 'متر';
    colorCode: string;
    colorName?: string;
    hexCode?: string;
    quantity: number;
    supplierId?: string;
    intendedPart?: FabricIntendedPart;
  }) => {
    let targetFabricId = data.fabricId;
    const newFabricClientId = 'fab-' + Date.now();
    const colorClientId = 'col-' + Date.now();

    if (!targetFabricId && data.newFabricName?.trim()) {
      const newFab: Fabric = {
        id: newFabricClientId,
        name: data.newFabricName.trim(),
        description: '',
        unit: data.unit || 'كيلو',
        supplier_id: data.supplierId,
        intended_part: data.intendedPart || 'all'
      };
      setFabrics((prev) => [...prev, newFab]);
      targetFabricId = newFab.id;
    }

    if (!targetFabricId) {
      return { success: false, message: 'يجب اختيار خامة أو كتابة اسم خامة جديدة', fabricId: '' };
    }

    const cleanCode = data.colorCode.trim().toUpperCase();
    const existingColor = fabricColors.find(
      (c) => c.fabric_id === targetFabricId && c.color_code.toUpperCase() === cleanCode
    );

    if (existingColor) {
      setFabricColors((prev) =>
        prev.map((c) =>
          c.id === existingColor.id
            ? { ...c, quantity: Number((c.quantity + data.quantity).toFixed(3)) }
            : c
        )
      );
    } else {
      const newColor: FabricColor = {
        id: colorClientId,
        fabric_id: targetFabricId,
        color_code: cleanCode,
        color_name: data.colorName || '',
        hex_code: data.hexCode || '#64748b',
        price_per_unit: 0,
        quantity: Math.max(0, data.quantity),
        reserved_quantity: 0
      };
      setFabricColors((prev) => [...prev, newColor]);
    }

    const promise = api
      .addFabricOrColor({
        ...data,
        intended_part: data.intendedPart || 'all',
        newFabricClientId,
        colorClientId
      })
      .then((res) => {
        if (res.fabric) {
          setFabrics((prev) => {
            const exists = prev.some((f) => f.id === res.fabric.id);
            return exists ? prev.map((f) => (f.id === res.fabric.id ? res.fabric : f)) : [...prev, res.fabric];
          });
        }
        if (res.color) {
          setFabricColors((prev) => {
            const exists = prev.some((c) => c.id === res.color.id);
            return exists ? prev.map((c) => (c.id === res.color.id ? res.color : c)) : [...prev, res.color];
          });
        }
        logAction('المخزن', `استلام كمية ${data.quantity} للون ${cleanCode}`);
        addFlashMessage(`تم حفظ بيانات اللون ${cleanCode} في قاعدة البيانات بنجاح`);
        return true;
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل حفظ الخامة في الباك إند', 'danger');
        return false;
      });

    return { success: true, message: 'تم الحفظ بنجاح', fabricId: targetFabricId, promise };
  };

  const recordTransaction = (data: {
    colorId: string;
    operation: 'add' | 'deduct';
    amount: number;
    modelCodeRef?: string;
    notes?: string;
    clientId?: string;
  }) => {
    const color = fabricColors.find((c) => c.id === data.colorId);
    if (!color) return { success: false, message: 'اللون غير موجود' };
    if (data.amount <= 0) return { success: false, message: 'الكمية يجب أن تكون أكبر من صفر' };

    if (data.operation === 'deduct' && color.quantity < data.amount) {
      return { success: false, message: 'الكمية الموجودة بالمخزن لا تكفي للصرف' };
    }

    const trId = data.clientId || makeIdempotentRequestId('tr');
    const timestamp = new Date().toLocaleString('ar-EG-u-nu-latn', { hour12: false });

    setFabricColors((prev) =>
      prev.map((c) => {
        if (c.id !== data.colorId) return c;
        const newQty =
          data.operation === 'add'
            ? Number((c.quantity + data.amount).toFixed(3))
            : Number((c.quantity - data.amount).toFixed(3));
        return { ...c, quantity: Math.max(0, newQty) };
      })
    );

    const transaction: FabricTransaction = {
      id: trId,
      color_id: data.colorId,
      fabric_id: color.fabric_id,
      model_code_ref: data.modelCodeRef || '',
      notes: data.notes || '',
      operation: data.operation,
      amount: data.amount,
      timestamp
    };
    setFabricTransactions((prev) => [transaction, ...prev]);

    const promise = api
      .recordFabricTransaction({
        id: trId,
        client_id: trId,
        colorId: data.colorId,
        operation: data.operation,
        amount: data.amount,
        modelCodeRef: data.modelCodeRef || '',
        notes: data.notes || '',
        timestamp
      })
      .then((res) => {
        if (res.color) {
          setFabricColors((prev) => prev.map((c) => (c.id === res.color.id ? res.color : c)));
        }
        if (res.transaction) {
          setFabricTransactions((prev) =>
            prev.map((t) => (t.id === trId ? res.transaction : t))
          );
        }
        const opText = data.operation === 'add' ? 'إضافة / مرتجع' : 'صرف للمقص';
        logAction('المخزن', `حركة ${opText} بمقدار ${data.amount} للون ${color.color_code}`);
        addFlashMessage(`تم تنفيذ حركة ${opText} بنجاح`);
        return true;
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تسجيل الحركة في الباك إند', 'danger');
        return false;
      });

    return { success: true, message: 'تم تنفيذ الحركة بنجاح', promise };
  };

  const exportWarehouseInventoryCsv = () => {
    const showPrices = canViewFabricPrices();
    const headers: CsvValue[] = [
      'الخامة',
      'كود اللون',
      'اسم اللون',
      'الكمية الفعلية',
      'الكمية المحجوزة',
      'المتاح للتصميم',
      'الوحدة',
      ...(showPrices ? ['سعر الوحدة', 'إجمالي القيمة'] : [])
    ];
    const rows: CsvValue[][] = fabricColors.map((color) => {
      const fabric = fabrics.find((f) => f.id === color.fabric_id);
      const available = Number((color.quantity - color.reserved_quantity).toFixed(3));
      const unitPrice = color.price_per_unit ?? 0;
      return [
        fabric?.name || 'غير معروف',
        color.color_code,
        color.color_name || '-',
        Number(Number(color.quantity || 0).toFixed(3)),
        Number(Number(color.reserved_quantity || 0).toFixed(3)),
        available,
        fabric?.unit || 'كيلو',
        ...(showPrices ? [unitPrice, Number((unitPrice * color.quantity).toFixed(2))] : [])
      ];
    });

    exportCsv(datedFileName('warehouse_inventory'), headers, rows);

    logAction('المخزن', 'تصدير تقرير جرد المخزن إلى ملف إكسيل');
    addFlashMessage('تم تحميل شيت جرد المخزن بنجاح');
  };

  const updateColorPrice = (colorId: string, price: number) => {
    setFabricColors((prev) =>
      prev.map((c) => (c.id === colorId ? { ...c, price_per_unit: Math.max(0, price) } : c))
    );
    api
      .updateColorPrice(colorId, Math.max(0, price))
      .then(() => {
        addFlashMessage('تم تحديث سعر خامة القماش بنجاح');
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تحديث السعر في الباك إند', 'danger');
      });
  };

  /**
   * تعديل بيانات لون القماش الأساسية (كود اللون، اسم اللون، درجة اللون، المورد، وسعر الوحدة).
   * يتم التحديث محلياً فوراً (Optimistic) ثم يُثبّت في الباك إند، مع الرجوع للحالة السابقة عند الفشل.
   */
  const updateFabricColorDetails = (
    colorId: string,
    updates: {
      color_code?: string;
      color_name?: string;
      hex_code?: string;
      price_per_unit?: number;
      supplier_id?: string;
    }
  ) => {
    const current = fabricColors.find((c) => c.id === colorId);
    if (!current) return { success: false, message: 'اللون غير موجود' };

    const payload: {
      color_code?: string;
      color_name?: string;
      hex_code?: string;
      price_per_unit?: number;
      supplier_id?: string;
    } = {};

    if (updates.color_code !== undefined) {
      const cleanCode = updates.color_code.trim();
      if (!cleanCode) return { success: false, message: 'كود اللون مطلوب ولا يمكن تركه فارغاً' };
      const duplicate = fabricColors.find(
        (c) =>
          c.id !== colorId &&
          c.fabric_id === current.fabric_id &&
          c.color_code.trim().toLowerCase() === cleanCode.toLowerCase()
      );
      if (duplicate) {
        return { success: false, message: `كود اللون (${cleanCode}) مسجل بالفعل على نفس الخامة` };
      }
      payload.color_code = cleanCode;
    }
    if (updates.color_name !== undefined) payload.color_name = updates.color_name.trim();
    if (updates.hex_code !== undefined) payload.hex_code = updates.hex_code.trim() || '#64748b';
    if (updates.price_per_unit !== undefined) {
      payload.price_per_unit = Math.max(0, Number(updates.price_per_unit) || 0);
    }
    if (updates.supplier_id !== undefined) {
      payload.supplier_id = updates.supplier_id.trim();
    }

    if (Object.keys(payload).length === 0) {
      return { success: false, message: 'لا توجد بيانات جديدة لتحديثها' };
    }

    const parentFab = fabrics.find((f) => f.id === current.fabric_id);
    const optimisticOwnSup =
      payload.supplier_id !== undefined ? payload.supplier_id : current.own_supplier_id || '';
    const optimisticEffSup = optimisticOwnSup || parentFab?.supplier_id || '';
    const optimisticSupName =
      suppliers.find((s) => s.id === optimisticEffSup)?.name || '';

    setFabricColors((prev) =>
      prev.map((c) =>
        c.id === colorId
          ? {
              ...c,
              ...payload,
              own_supplier_id: optimisticOwnSup,
              supplier_id: optimisticEffSup,
              supplier_name: optimisticSupName
            }
          : c
      )
    );

    api
      .updateFabricColor(colorId, payload)
      .then((saved) => {
        setFabricColors((prev) =>
          prev.map((c) =>
            c.id === colorId
              ? {
                  ...c,
                  color_code: saved?.color_code ?? payload.color_code ?? c.color_code,
                  color_name: saved?.color_name ?? payload.color_name ?? c.color_name,
                  hex_code: saved?.hex_code ?? payload.hex_code ?? c.hex_code,
                  price_per_unit: saved?.price_per_unit ?? payload.price_per_unit ?? c.price_per_unit,
                  supplier_id: saved?.supplier_id ?? optimisticEffSup,
                  own_supplier_id: saved?.own_supplier_id ?? optimisticOwnSup,
                  supplier_name: saved?.supplier_name ?? optimisticSupName
                }
              : c
          )
        );
        const label = saved?.color_code || payload.color_code || current.color_code;
        const changedParts: string[] = [];
        if (payload.color_code !== undefined) changedParts.push(`الكود: ${payload.color_code}`);
        if (payload.color_name !== undefined) changedParts.push(`الاسم: ${payload.color_name || 'بدون'}`);
        if (payload.hex_code !== undefined) changedParts.push(`الدرجة: ${payload.hex_code}`);
        if (payload.price_per_unit !== undefined) changedParts.push(`السعر: ${payload.price_per_unit}`);
        if (payload.supplier_id !== undefined) {
          changedParts.push(`المورد: ${saved?.supplier_name || optimisticSupName || 'افتراضي الخامة'}`);
        }
        logAction(
          'مخزن الأقمشة',
          `تعديل بيانات اللون ${label}${changedParts.length ? ` (${changedParts.join(' • ')})` : ''}`
        );
        addFlashMessage(`تم تحديث بيانات اللون ${label} بنجاح`);
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تحديث بيانات اللون في الباك إند', 'danger');
      });

    return { success: true, message: 'تم تحديث بيانات اللون بنجاح' };
  };

  const updateFabricDetails = async (
    fabricId: string,
    updates: {
      name?: string;
      description?: string;
      unit?: 'توب' | 'كيلو' | 'متر';
      supplier_id?: string;
      intended_part?: FabricIntendedPart;
    }
  ): Promise<{ success: boolean; message: string }> => {
    const current = fabrics.find((f) => f.id === fabricId);
    if (!current) return { success: false, message: 'الخامة غير موجودة' };

    setFabrics((prev) =>
      prev.map((f) => (f.id === fabricId ? { ...f, ...updates } : f))
    );

    try {
      const saved = await api.updateFabric(fabricId, updates);
      setFabrics((prev) =>
        prev.map((f) =>
          f.id === fabricId
            ? {
                ...f,
                name: saved?.name ?? updates.name ?? f.name,
                description: saved?.description ?? updates.description ?? f.description,
                unit: saved?.unit ?? updates.unit ?? f.unit,
                supplier_id: saved?.supplier_id ?? updates.supplier_id ?? f.supplier_id,
                intended_part: saved?.intended_part ?? updates.intended_part ?? f.intended_part
              }
            : f
        )
      );
      const label = saved?.name || current.name;
      const partText = updates.intended_part
        ? ` (${FABRIC_INTENDED_PART_LABELS[updates.intended_part]})`
        : '';
      addFlashMessage(`تم تحديث بيانات الخامة «${label}»${partText} بنجاح`);
      return { success: true, message: 'تم تحديث بيانات الخامة بنجاح' };
    } catch (err: any) {
      refreshState();
      const msg = err?.message || 'فشل تحديث بيانات الخامة في الباك إند';
      addFlashMessage(msg, 'danger');
      return { success: false, message: msg };
    }
  };

  // Accessories Actions
  const addAccessoryType = (name: string, description: string = '') => {
    const trimmed = name.trim();
    const existing = accessoryTypes.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) return existing.id;
    const newId = 'type-' + Date.now();
    const newType: AccessoryType = {
      id: newId,
      name: trimmed,
      description
    };
    setAccessoryTypes((prev) => [...prev, newType]);
    api
      .createAccessoryType(newType)
      .then((saved) => {
        setAccessoryTypes((prev) => prev.map((t) => (t.id === newId ? saved : t)));
        logAction('مخزن الإكسسوارات', `إضافة تصنيف إكسسوار جديد: ${trimmed}`);
        addFlashMessage(`تم إضافة تصنيف "${trimmed}" بنجاح`);
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل إضافة التصنيف في الباك إند', 'danger');
      });
    return newId;
  };

  const addAccessoryItem = (data: {
    type_id: string;
    type_name?: string;
    code: string;
    name: string;
    image?: string;
    unit: AccessoryUnit;
    quantity: number;
    price_per_unit: number;
    supplier_id?: string;
    min_threshold: number;
    usage_type?: AccessoryUsageType;
    custom_model_code?: string;
    target_quantity?: number;
    delivered_quantity?: number;
    is_general_consumable?: boolean;
    link_model?: {
      modelId: string;
      target_type?: 'shirt' | 'pants' | 'jacket' | 'single';
      piece_consumption?: number;
      planned_quantity?: number;
    };
  }) => {
    const cleanCode = data.code.trim().toUpperCase();
    const existing = accessoryItems.find((a) => a.code.toUpperCase() === cleanCode);
    if (existing) {
      return { success: false, message: 'كود الإكسسوار مستخدم بالفعل!', itemId: '' };
    }

    const matchedType = accessoryTypes.find((t) => t.id === data.type_id);
    const newItemId = 'acc-' + Date.now();
    const usageType = data.usage_type || 'stock';
    const isCarryover = usageType === 'carryover';
    // الرصيد السابق/المرحّل: لا حد تنبيه ولا بيانات موديل مخصص.
    const targetQty = isCarryover
      ? 0
      : usageType === 'custom_model'
      ? data.target_quantity || data.min_threshold
      : data.min_threshold;
    const deliveredQty = isCarryover
      ? 0
      : usageType === 'custom_model'
      ? data.delivered_quantity ?? data.quantity
      : data.quantity;

    const newItem: AccessoryItem = {
      id: newItemId,
      type_id: data.type_id,
      type_name: matchedType?.name || data.type_name || 'عام',
      code: cleanCode,
      name: data.name.trim(),
      image: data.image || '',
      unit: data.unit,
      quantity: Math.max(0, data.quantity),
      reserved_quantity: 0,
      price_per_unit: Math.max(0, data.price_per_unit),
      supplier_id: data.supplier_id,
      min_threshold: isCarryover ? 0 : Math.max(0, data.min_threshold),
      usage_type: usageType,
      custom_model_code: isCarryover ? '' : data.custom_model_code?.trim(),
      target_quantity: targetQty,
      delivered_quantity: deliveredQty,
      withdrawn_for_model: false,
      is_general_consumable: Boolean(data.is_general_consumable),
      created_at: new Date().toISOString().slice(0, 10)
    };

    setAccessoryItems((prev) => [newItem, ...prev]);
    api
      .createAccessory(newItem)
      .then((saved) => {
        setAccessoryItems((prev) => prev.map((it) => (it.id === newItemId ? saved : it)));
        logAction('مخزن الإكسسوارات', `إضافة إكسسوار جديد: ${newItem.name} (${newItem.code})`);
        addFlashMessage(`تم إضافة صنف الإكسسوار "${newItem.name}" بنجاح`);
        // الربط بالموديل يتم بعد تأكيد إنشاء الإكسسوار في الباك إند حتى يُلتقط
        // سعر الوحدة التاريخي وتُحدَّث الكميات المحجوزة بدون سباق بين الطلبين.
        if (data.link_model) {
          addModelAccessory(data.link_model.modelId, {
            id: saved?.id || newItemId,
            code: saved?.code || cleanCode,
            name: saved?.name || newItem.name,
            unit: saved?.unit || newItem.unit,
            image: saved?.image || newItem.image,
            target_type: data.link_model.target_type,
            piece_consumption: data.link_model.piece_consumption,
            planned_quantity: data.link_model.planned_quantity
          });
        }
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل إضافة الإكسسوار في الباك إند', 'danger');
      });

    return { success: true, message: 'تم الحفظ بنجاح', itemId: newItemId };
  };

  const updateAccessoryItem = (id: string, updates: Partial<AccessoryItem>) => {
    // لا يُرسل سعر الوحدة للباك إند إلا لمن يملك صلاحية تعديل أسعار الإكسسوارات،
    // حتى لا تُرفض تعديلات المخزون العادية بخطأ 403.
    const safeUpdates: Partial<AccessoryItem> = { ...updates };
    if (!canEditAccessoryPrices()) {
      delete (safeUpdates as any).price_per_unit;
    }
    setAccessoryItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...safeUpdates } : item))
    );
    api
      .updateAccessory(id, safeUpdates)
      .then((saved) => {
        setAccessoryItems((prev) => prev.map((item) => (item.id === id ? saved : item)));
        logAction('مخزن الإكسسوارات', `تعديل بيانات الصنف: ${updates.name || id}`);
        addFlashMessage('تم تحديث بيانات الصنف بنجاح');
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تحديث الصنف في الباك إند', 'danger');
      });
  };

  const deleteAccessoryItem = (id: string) => {
    const item = accessoryItems.find((a) => a.id === id);
    if (!item) return { success: false, message: 'الصنف غير موجود' };
    if (item.reserved_quantity > 0) {
      return { success: false, message: 'لا يمكن حذف صنف محجوز منه كميات لموديلات تحت التشغيل!' };
    }
    setAccessoryItems((prev) => prev.filter((a) => a.id !== id));
    api
      .deleteAccessory(id)
      .then(() => {
        logAction('مخزن الإكسسوارات', `حذف صنف إكسسوار: ${item.name}`);
        addFlashMessage('تم حذف الصنف بنجاح');
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل حذف الصنف من الباك إند', 'danger');
      });
    return { success: true, message: 'تم حذف الصنف بنجاح' };
  };

  const markAccessoryWithdrawn = (accessoryId: string) => {
    setAccessoryItems((prev) =>
      prev.map((item) => (item.id === accessoryId ? { ...item, withdrawn_for_model: true } : item))
    );
    api
      .markAccessoryWithdrawn(accessoryId)
      .then(() => {
        addFlashMessage('تم تسجيل سحب الإكسسوار بالكامل للموديل بنجاح');
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تحديث حالة السحب في الباك إند', 'danger');
      });
  };

  const recordAccessoryTransaction = (data: {
    accessoryId: string;
    operation: 'add' | 'deduct';
    amount: number;
    modelCodeRef?: string;
    notes?: string;
    clientId?: string;
  }) => {
    const item = accessoryItems.find((a) => a.id === data.accessoryId);
    if (!item) return { success: false, message: 'الصنف غير موجود' };
    if (data.amount <= 0) return { success: false, message: 'الكمية يجب أن تكون أكبر من صفر' };

    if (data.operation === 'deduct' && item.quantity < data.amount) {
      return { success: false, message: 'الرصيد المتاح لا يكفي للصرف' };
    }

    const trId = data.clientId || makeIdempotentRequestId('acc-tr');
    const timestamp = new Date().toLocaleString('ar-EG-u-nu-latn', { hour12: false });

    setAccessoryItems((prev) =>
      prev.map((a) => {
        if (a.id !== data.accessoryId) return a;
        const newQty =
          data.operation === 'add'
            ? Number((a.quantity + data.amount).toFixed(2))
            : Number((a.quantity - data.amount).toFixed(2));

        let newDelivered = a.delivered_quantity;
        if (a.usage_type === 'custom_model' && data.operation === 'add') {
          newDelivered = Number(((a.delivered_quantity || 0) + data.amount).toFixed(2));
        }

        return {
          ...a,
          quantity: Math.max(0, newQty),
          delivered_quantity: newDelivered
        };
      })
    );

    const transaction: AccessoryTransaction = {
      id: trId,
      accessory_id: item.id,
      accessory_code: item.code,
      accessory_name: item.name,
      operation: data.operation,
      amount: data.amount,
      model_code_ref: data.modelCodeRef || '',
      notes: data.notes || '',
      timestamp
    };
    setAccessoryTransactions((prev) => [transaction, ...prev]);

    const promise = api
      .recordAccessoryTransaction({
        id: trId,
        client_id: trId,
        accessoryId: data.accessoryId,
        operation: data.operation,
        amount: data.amount,
        modelCodeRef: data.modelCodeRef || '',
        notes: data.notes || '',
        timestamp
      })
      .then((res) => {
        if (res.accessory) {
          setAccessoryItems((prev) =>
            prev.map((a) => (a.id === res.accessory.id ? res.accessory : a))
          );
        }
        if (res.transaction) {
          setAccessoryTransactions((prev) =>
            prev.map((t) => (t.id === trId ? res.transaction : t))
          );
        }
        const opText = data.operation === 'add' ? 'إضافة / توريد' : 'صرف للتشغيل';
        logAction('مخزن الإكسسوارات', `حركة ${opText} بمقدار ${data.amount} للصنف ${item.code}`);
        addFlashMessage(`تم تسجيل حركة ${opText} بنجاح`);
        return true;
      })
      .catch((err) => {
        refreshState();
        addFlashMessage(err.message || 'فشل تسجيل حركة الإكسسوار في الباك إند', 'danger');
        return false;
      });

    return { success: true, message: 'تم تنفيذ الحركة بنجاح', promise };
  };

  const exportAccessoryInventoryCsv = () => {
    const showPrices = canViewAccessoryPrices();
    const headers: CsvValue[] = [
      'التصنيف',
      'الكود',
      'الاسم',
      'النوع',
      'الرصيد الحالي',
      'المحجوز',
      'المتاح',
      'الحد الأدنى / المطلوب',
      'الوحدة',
      ...(showPrices ? ['سعر الوحدة', 'إجمالي القيمة'] : [])
    ];
    const rows: CsvValue[][] = accessoryItems.map((a) => [
      a.type_name,
      a.code,
      a.name,
      a.usage_type === 'custom_model'
        ? `خاص بموديل ${a.custom_model_code || ''}`
        : a.usage_type === 'carryover'
        ? 'رصيد سابق / مرحّل'
        : 'رصيد مستمر',
      a.quantity,
      a.reserved_quantity,
      a.quantity - a.reserved_quantity,
      a.usage_type === 'custom_model'
        ? a.target_quantity || a.min_threshold
        : a.usage_type === 'carryover' || Number(a.min_threshold ?? 0) <= 0
        ? '0 (ملغي)'
        : a.min_threshold,
      a.unit,
      ...(showPrices
        ? [
            a.price_per_unit ?? 0,
            Number(((a.price_per_unit ?? 0) * a.quantity).toFixed(2))
          ]
        : [])
    ]);

    exportCsv(datedFileName('accessories_inventory'), headers, rows);

    logAction('مخزن الإكسسوارات', 'تصدير شيت جرد الإكسسوارات إلى إكسيل');
    addFlashMessage('تم تصدير جرد الإكسسوارات بنجاح');
  };

  // Design Actions

  const issueModelAccessories = async (
    modelId: string,
    data: {
      issuedTo?: string;
      notes?: string;
      accessoryIds?: string[];
      quantities?: Record<string, number>;
    } = {}
  ): Promise<{ success: boolean; message: string }> => {
    const targetModel = models.find((m) => m.id === modelId);
    try {
      const res = await api.issueAccessories(modelId, {
        issued_to: data.issuedTo || '',
        notes: data.notes || '',
        accessory_ids: data.accessoryIds || [],
        quantities: data.quantities || {},
        user_name: currentUser?.real_name || ''
      });
      await refreshState();
      const modelCode = targetModel?.model_code || res?.model?.model_code || '';
      const count = Array.isArray(res?.issued_accessories) ? res.issued_accessories.length : 0;
      logAction(
        'مخزن الإكسسوارات',
        `صرف وتسليم إكسسوارات الموديل ${modelCode} من مخزن الإكسسوارات (${count} صنف)`
      );
      const message = res?.message || 'تم صرف وتسليم الإكسسوارات بنجاح';
      addFlashMessage(message);
      return { success: true, message };
    } catch (err: any) {
      refreshState();
      const message = err?.message || 'فشل صرف الإكسسوارات في الباك إند';
      addFlashMessage(message, 'danger');
      return { success: false, message };
    }
  };

  const addPurchaseRequest = async (data: {
    item_name: string;
    quantity: number;
    unit?: string;
    image?: string;
    model_id?: string;
    model_code_text?: string;
    category?: PurchaseRequestCategory | string;
    notes?: string;
  }): Promise<{ success: boolean; message: string; request?: PurchaseRequest }> => {
    const cleanName = (data.item_name || '').trim();
    if (!cleanName) {
      addFlashMessage('يرجى إدخال اسم الصنف المطلوب شراؤه', 'warning');
      return { success: false, message: 'اسم الصنف مطلوب' };
    }
    const qty = Number(data.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      addFlashMessage('الكمية يجب أن تكون أكبر من صفر', 'warning');
      return { success: false, message: 'الكمية يجب أن تكون أكبر من صفر' };
    }
    try {
      const saved: PurchaseRequest = await api.createPurchaseRequest({
        item_name: cleanName,
        quantity: qty,
        unit: (data.unit || 'قطعة').trim() || 'قطعة',
        image: (data.image || '').trim(),
        model_id: data.model_id || '',
        model_code_text: (data.model_code_text || '').trim(),
        category: data.category || 'إكسسوارات',
        notes: (data.notes || '').trim()
      });
      setPurchaseRequests((prev: PurchaseRequest[]) => [
        saved,
        ...prev.filter((r) => r.id !== saved.id)
      ]);
      addFlashMessage(`تم تسجيل طلب الشراء "${saved.item_name}" بنجاح`);
      return { success: true, message: 'تم تسجيل طلب الشراء بنجاح', request: saved };
    } catch (err: any) {
      const msg = err?.message || 'فشل تسجيل طلب الشراء في السيرفر';
      addFlashMessage(msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const updatePurchaseRequest = async (
    id: string,
    updates: {
      item_name?: string;
      quantity?: number;
      unit?: string;
      image?: string;
      model_id?: string;
      model_code_text?: string;
      category?: PurchaseRequestCategory | string;
      notes?: string;
    }
  ): Promise<{ success: boolean; message: string; request?: PurchaseRequest }> => {
    try {
      const saved: PurchaseRequest = await api.updatePurchaseRequest(id, updates);
      setPurchaseRequests((prev: PurchaseRequest[]) =>
        prev.map((r) => (r.id === id ? saved : r))
      );
      addFlashMessage(`تم تحديث طلب الشراء "${saved.item_name}" بنجاح`);
      return { success: true, message: 'تم التحديث بنجاح', request: saved };
    } catch (err: any) {
      const msg = err?.message || 'فشل تحديث طلب الشراء في السيرفر';
      addFlashMessage(msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const deletePurchaseRequest = async (
    id: string
  ): Promise<{ success: boolean; message: string }> => {
    const existing = (purchaseRequests as PurchaseRequest[]).find((r) => r.id === id);
    try {
      await api.deletePurchaseRequest(id);
      setPurchaseRequests((prev: PurchaseRequest[]) => prev.filter((r) => r.id !== id));
      addFlashMessage(
        existing ? `تم حذف طلب الشراء "${existing.item_name}"` : 'تم حذف طلب الشراء بنجاح'
      );
      return { success: true, message: 'تم الحذف بنجاح' };
    } catch (err: any) {
      refreshState();
      const msg = err?.message || 'فشل حذف طلب الشراء';
      addFlashMessage(msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const markPurchaseRequestPurchased = async (
    id: string,
    data: {
      purchased_price: number;
      supplier_id?: string;
      supplier_name?: string;
      purchase_notes?: string;
    }
  ): Promise<{ success: boolean; message: string; request?: PurchaseRequest }> => {
    const price = Number(data.purchased_price);
    if (!Number.isFinite(price) || price < 0) {
      addFlashMessage('يرجى إدخال سعر الشراء بشكل صحيح', 'warning');
      return { success: false, message: 'سعر الشراء غير صحيح' };
    }
    try {
      const saved: PurchaseRequest = await api.markPurchaseRequestPurchased(id, {
        purchased_price: price,
        supplier_id: data.supplier_id || '',
        supplier_name: (data.supplier_name || '').trim(),
        purchase_notes: (data.purchase_notes || '').trim()
      });
      setPurchaseRequests((prev: PurchaseRequest[]) =>
        prev.map((r) => (r.id === id ? saved : r))
      );
      addFlashMessage(`تم تسجيل شراء "${saved.item_name}" ونقله إلى طلبات الشراء السابقة ✅`);
      return { success: true, message: 'تم تسجيل الشراء بنجاح', request: saved };
    } catch (err: any) {
      const msg = err?.message || 'فشل تأكيد شراء الطلب';
      addFlashMessage(msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const exportPurchaseRequestsCsv = (mode: 'pending' | 'purchased' | 'all' = 'all') => {
    const list: PurchaseRequest[] = (purchaseRequests || []).filter((r: PurchaseRequest) =>
      mode === 'all' ? true : r.status === mode
    );
    const headers: CsvValue[] =
      mode === 'purchased'
        ? [
            'اسم الصنف',
            'التصنيف',
            'الكمية',
            'الوحدة',
            'الموديل',
            'سعر الشراء (ج.م)',
            'المورد',
            'تاريخ الشراء',
            'تم الشراء بواسطة',
            'ملاحظات الشراء',
            'ملاحظات الطلب'
          ]
        : [
            'اسم الصنف',
            'التصنيف',
            'الكمية',
            'الوحدة',
            'الموديل',
            'الحالة',
            'سعر الشراء (ج.م)',
            'المورد',
            'تاريخ الطلب',
            'أنشأه',
            'تاريخ الشراء',
            'تم الشراء بواسطة',
            'ملاحظات'
          ];

    const rows: CsvValue[][] = list.map((r) =>
      mode === 'purchased'
        ? [
            r.item_name,
            r.category || 'أخرى',
            r.quantity,
            r.unit || 'قطعة',
            r.model_code || r.model_code_text || '—',
            r.purchased_price ?? 0,
            r.supplier_name || '—',
            r.purchased_at || '—',
            r.purchased_by || '—',
            r.purchase_notes || '',
            r.notes || ''
          ]
        : [
            r.item_name,
            r.category || 'أخرى',
            r.quantity,
            r.unit || 'قطعة',
            r.model_code || r.model_code_text || '—',
            r.status === 'purchased' ? 'تم الشراء' : 'قيد الانتظار',
            r.purchased_price ?? '—',
            r.supplier_name || '—',
            r.created_at || '—',
            r.created_by || '—',
            r.purchased_at || '—',
            r.purchased_by || '—',
            r.notes || ''
          ]
    );

    const filePrefix =
      mode === 'purchased'
        ? 'purchase_requests_history'
        : mode === 'pending'
        ? 'purchase_requests_pending'
        : 'purchase_requests_all';
    exportCsv(datedFileName(filePrefix), headers, rows);

    const modeLabel =
      mode === 'purchased'
        ? 'سجل طلبات الشراء السابقة'
        : mode === 'pending'
        ? 'طلبات الشراء الجارية'
        : 'كافة طلبات الشراء';
    logAction('طلبات الشراء', `تصدير ${modeLabel} إلى ملف Excel (${list.length} صنف)`, {
      persist: true,
      actionType: 'export',
      targetName: modeLabel
    });
    addFlashMessage(`تم تصدير ${modeLabel} بنجاح`);
  };

  return {
    addFabricOrColor,
    recordTransaction,
    exportWarehouseInventoryCsv,
    updateColorPrice,
    updateFabricColorDetails,
    updateFabricDetails,
    addAccessoryType,
    addAccessoryItem,
    updateAccessoryItem,
    deleteAccessoryItem,
    markAccessoryWithdrawn,
    recordAccessoryTransaction,
    exportAccessoryInventoryCsv,
    issueModelAccessories,
    addPurchaseRequest,
    updatePurchaseRequest,
    deletePurchaseRequest,
    markPurchaseRequestPurchased,
    exportPurchaseRequestsCsv
  };
};
