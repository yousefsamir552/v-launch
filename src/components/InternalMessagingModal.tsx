import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  CheckCircle2,
  FolderOpen,
  Forward,
  Image as ImageIcon,
  LogOut,
  MessageSquare,
  Mic,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Star,
  Tag,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  X,
  ArrowRight,
  RefreshCw,
  Maximize2
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { useChat } from '../context/ChatContext';
import { UserAvatar } from './UserAvatar';
import type {
  ChatContact,
  ChatConversation,
  ChatConversationMediaResponse,
  ChatDeletedAuditMessage,
  ChatMessage,
  ChatModelCardSnapshot,
  ChatReactionEmoji,
  ChatSavedMessageItem,
  ChatTypingEntry,
  DesignModel,
  ChatBotAlertTopic
} from '../types';
import { CHAT_BOT_ALERT_TOPIC_META } from '../types';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import {
  ChatAckDetailsModal,
  ChatForwardModal,
  ChatMediaDrawer,
  ChatModelCardBubble,
  ChatModelPickerModal,
  ChatModelQuickPreviewModal,
  renderTextWithMentions
} from './chat/ChatPhase2Widgets';
import { ChatAuthImage } from './chat/ChatAuthImage';
import {
  compressChatImage,
  formatDurationMMSS,
  formatLastSeenArabic,
  resolveChatMediaUrl
} from '../utils/chatMedia';
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission
} from '../utils/chatSounds';
import { formatLatinDateTime, formatLatinTime, toLatinDigits } from '../utils/latinDigits';

interface InternalMessagingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenModel?: (modelId: string) => boolean;
}

const MAX_VOICE_SECONDS = 120;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const REACTION_EMOJIS: ChatReactionEmoji[] = ['👍', '✅', '👀'];

type SidebarTab = 'chats' | 'contacts' | 'saved' | 'deleted_audit';

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg'
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore
    }
  }
  return '';
}

function typingBannerText(entries: ChatTypingEntry[] | undefined, isGroup: boolean): string {
  if (!entries || entries.length === 0) return '';
  const recording = entries.find((e) => e.mode === 'recording');
  if (recording) {
    return isGroup ? `🎤 ${recording.user_name} يسجّل ريكورد...` : '🎤 يسجّل ريكورد...';
  }
  const typing = entries[0];
  return isGroup ? `${typing.user_name} يكتب الآن...` : 'يكتب الآن...';
}

export const InternalMessagingModal: React.FC<InternalMessagingModalProps> = ({
  isOpen,
  onClose,
  onOpenModel
}) => {
  const { currentUser, globalSettings, models, addFlashMessage } = useApp();
  const {
    totalUnreadCount,
    unreadMentionsCount,
    perConversationUnread,
    perConversationMentions,
    mutedConversationIds,
    latestMessageId,
    onlineUserKeys,
    lastSeenMap,
    typingMap,
    targetConversationId,
    clearTargetConversationId,
    setActiveConversationId,
    refreshPulse
  } = useChat();

  const isSudo =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);
  const myKey = currentUser?.id || '';

  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('chats');
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [contacts, setContacts] = useState<ChatContact[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);

  useEffect(() => {
    setActiveConversationId(isOpen ? selectedConvId : null);
    return () => {
      setActiveConversationId(null);
    };
  }, [isOpen, selectedConvId, setActiveConversationId]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<ChatMessage[]>([]);
  const [activePinIndex, setActivePinIndex] = useState<number>(0);
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // In-chat Search & Media Drawer
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState('');
  const [showMediaDrawer, setShowMediaDrawer] = useState(false);
  const [convMedia, setConvMedia] = useState<ChatConversationMediaResponse | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);

  // Composer state
  const [messageText, setMessageText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [pendingImagePreview, setPendingImagePreview] = useState<string>('');
  const [isCompressingImage, setIsCompressingImage] = useState(false);

  // Phase 2 Composer enhancements: Model Card, Reply, @Mentions, Require Ack
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [pendingModel, setPendingModel] = useState<DesignModel | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [requireAck, setRequireAck] = useState(false);
  const [pendingMentionKeys, setPendingMentionKeys] = useState<string[]>([]);
  const [pendingMentionsAll, setPendingMentionsAll] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);

  // Phase 2 Modals: Forward, Ack Details, Quick Model Preview, Saved Messages
  const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
  const [isForwarding, setIsForwarding] = useState(false);
  const [ackDetailsMsg, setAckDetailsMsg] = useState<ChatMessage | null>(null);
  const [quickPreviewModel, setQuickPreviewModel] = useState<ChatModelCardSnapshot | null>(null);
  const [savedItems, setSavedItems] = useState<ChatSavedMessageItem[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [readReceiptPopoverId, setReadReceiptPopoverId] = useState<number | null>(null);

  // Voice recording state (max 120s auto-stop)
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedPreviewUrl, setRecordedPreviewUrl] = useState<string>('');
  const [recordedDuration, setRecordedDuration] = useState<number>(0);

  // Ring cooldown map: conversationId -> unix timestamp ms when cooldown ends
  const [ringCooldownMap, setRingCooldownMap] = useState<Record<number, number>>({});
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  // Group creation & management modals
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState('');
  const [newGroupMembers, setNewGroupMembers] = useState<string[]>([]);
  const [groupMemberSearch, setGroupMemberSearch] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);

  const [showManageMembers, setShowManageMembers] = useState(false);
  const [addMemberQuery, setAddMemberQuery] = useState('');

  // Sudo Deleted Audit (48h)
  const [deletedAuditItems, setDeletedAuditItems] = useState<ChatDeletedAuditMessage[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Fullscreen image viewer
  const [fullscreenImageUrl, setFullscreenImageUrl] = useState<string | null>(null);

  // Desktop notifications permission state
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    () => getBrowserNotificationPermission()
  );

  // Mobile responsive view (show sidebar or chat pane on narrow screens)
  const [mobileShowChat, setMobileShowChat] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordSecondsRef = useRef<number>(0);
  const discardRecordingRef = useRef<boolean>(false);
  const lastTypingSentRef = useRef<number>(0);
  const typingClearTimerRef = useRef<number | null>(null);

  // 1-second ticker for ring cooldown countdown & 2h delete visibility
  useEffect(() => {
    if (!isOpen) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  const loadConversationsAndContacts = useCallback(async () => {
    if (!currentUser?.id) return;
    setLoadingConvs(true);
    try {
      const [convRes, contactsRes] = await Promise.all([
        api.getChatConversations(),
        api.getChatContacts()
      ]);
      setConversations(convRes.conversations || []);
      setContacts(contactsRes.contacts || []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل قائمة المحادثات', 'danger');
    } finally {
      setLoadingConvs(false);
    }
  }, [currentUser?.id, addFlashMessage]);

  const loadMessages = useCallback(
    async (convId: number, silent = false, searchQuery = '') => {
      if (!convId) return;
      if (!silent) setLoadingMsgs(true);
      try {
        const res = await api.getChatMessages(
          convId,
          searchQuery.trim() ? { search: searchQuery.trim() } : undefined
        );
        setMessages(res.messages || []);
        if (Array.isArray(res.pinned_messages)) {
          setPinnedMessages(res.pinned_messages);
          setActivePinIndex(0);
        }
        if (!searchQuery.trim()) {
          await api.markChatConversationRead(convId).catch(() => {});
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId ? { ...c, unread_count: 0, unread_mentions_count: 0 } : c
            )
          );
          refreshPulse();
        }
      } catch (err: any) {
        if (!silent) {
          addFlashMessage(err?.message || 'تعذر تحميل رسائل المحادثة', 'danger');
        }
      } finally {
        if (!silent) setLoadingMsgs(false);
      }
    },
    [addFlashMessage, refreshPulse]
  );

  const loadConversationMedia = useCallback(
    async (convId: number) => {
      if (!convId) return;
      setLoadingMedia(true);
      try {
        const res = await api.getChatConversationMedia(convId);
        setConvMedia(res);
      } catch (err: any) {
        addFlashMessage(err?.message || 'تعذر تحميل وسائط المحادثة', 'danger');
      } finally {
        setLoadingMedia(false);
      }
    },
    [addFlashMessage]
  );

  const loadSavedMessages = useCallback(async () => {
    if (!currentUser?.id) return;
    setLoadingSaved(true);
    try {
      const res = await api.getChatSavedMessages();
      setSavedItems(res.saved_messages || []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل المحفوظات', 'danger');
    } finally {
      setLoadingSaved(false);
    }
  }, [currentUser?.id, addFlashMessage]);

  const loadDeletedAudit = useCallback(async () => {
    if (!isSudo) return;
    setLoadingAudit(true);
    try {
      const res = await api.getChatDeletedAudit();
      setDeletedAuditItems(res.deleted_messages || []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل سجل المحذوفات', 'danger');
    } finally {
      setLoadingAudit(false);
    }
  }, [isSudo, addFlashMessage]);

  // Initial load on open
  useEffect(() => {
    if (!isOpen) return;
    loadConversationsAndContacts();
    setNotifPermission(getBrowserNotificationPermission());
  }, [isOpen, loadConversationsAndContacts]);

  // Jump straight to targetConversationId (e.g. when clicking "فتح الشات" from Incoming Ring Overlay or Desktop Notification)
  useEffect(() => {
    if (!isOpen || targetConversationId == null) return;
    setSidebarTab('chats');
    setSelectedConvId(targetConversationId);
    setMobileShowChat(true);
    clearTargetConversationId();
  }, [isOpen, targetConversationId, clearTargetConversationId]);

  // Auto-select first conversation on desktop if none selected
  useEffect(() => {
    if (isOpen && selectedConvId == null && conversations.length > 0 && sidebarTab === 'chats') {
      setSelectedConvId(conversations[0].id);
    }
  }, [isOpen, selectedConvId, conversations, sidebarTab]);

  // Load messages when selected conversation changes
  useEffect(() => {
    if (!isOpen || !selectedConvId) return;
    setShowManageMembers(false);
    setShowInChatSearch(false);
    setInChatSearchQuery('');
    setShowMediaDrawer(false);
    setConvMedia(null);
    setReplyingTo(null);
    setPendingModel(null);
    setRequireAck(false);
    setPendingMentionKeys([]);
    setPendingMentionsAll(false);
    setMentionQuery(null);
    setReadReceiptPopoverId(null);
    loadMessages(selectedConvId, false);
  }, [isOpen, selectedConvId, loadMessages]);

  // Debounced in-chat search
  useEffect(() => {
    if (!isOpen || !selectedConvId || !showInChatSearch) return;
    const t = window.setTimeout(() => {
      loadMessages(selectedConvId, false, inChatSearchQuery);
    }, 280);
    return () => window.clearTimeout(t);
  }, [isOpen, selectedConvId, showInChatSearch, inChatSearchQuery, loadMessages]);

  // Load media drawer when toggled open
  useEffect(() => {
    if (isOpen && selectedConvId && showMediaDrawer) {
      loadConversationMedia(selectedConvId);
    }
  }, [isOpen, selectedConvId, showMediaDrawer, loadConversationMedia]);

  // Live refresh whenever pulse detects a new latestMessageId
  useEffect(() => {
    if (!isOpen || latestMessageId == null) return;
    loadConversationsAndContacts();
    if (selectedConvId && !inChatSearchQuery.trim()) {
      loadMessages(selectedConvId, true);
    }
  }, [
    isOpen,
    latestMessageId,
    selectedConvId,
    inChatSearchQuery,
    loadConversationsAndContacts,
    loadMessages
  ]);

  // Load saved messages when Saved tab is opened
  useEffect(() => {
    if (isOpen && sidebarTab === 'saved') {
      loadSavedMessages();
    }
  }, [isOpen, sidebarTab, loadSavedMessages]);

  // Load Sudo deleted audit whenever that tab is opened
  useEffect(() => {
    if (isOpen && sidebarTab === 'deleted_audit' && isSudo) {
      loadDeletedAudit();
    }
  }, [isOpen, sidebarTab, isSudo, loadDeletedAudit]);

  // Scroll to bottom when messages update (unless searching)
  useEffect(() => {
    if (isOpen && selectedConvId && !inChatSearchQuery.trim()) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, selectedConvId, messages.length, inChatSearchQuery]);

  // Escape key closes topmost overlay first, then main chat modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (fullscreenImageUrl) {
        setFullscreenImageUrl(null);
      } else if (quickPreviewModel) {
        setQuickPreviewModel(null);
      } else if (ackDetailsMsg) {
        setAckDetailsMsg(null);
      } else if (forwardingMsg) {
        setForwardingMsg(null);
      } else if (showModelPicker) {
        setShowModelPicker(false);
      } else if (showNewGroupModal) {
        setShowNewGroupModal(false);
      } else if (showManageMembers) {
        setShowManageMembers(false);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [
    isOpen,
    fullscreenImageUrl,
    quickPreviewModel,
    ackDetailsMsg,
    forwardingMsg,
    showModelPicker,
    showNewGroupModal,
    showManageMembers,
    onClose
  ]);

  // Clean up object URLs & active recording when modal closes
  const cleanupRecordingStreams = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      discardRecordingRef.current = true;
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    setIsRecording(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      cleanupRecordingStreams();
      if (pendingImagePreview) {
        URL.revokeObjectURL(pendingImagePreview);
        setPendingImagePreview('');
        setPendingImageFile(null);
      }
      if (recordedPreviewUrl) {
        URL.revokeObjectURL(recordedPreviewUrl);
        setRecordedPreviewUrl('');
        setRecordedBlob(null);
      }
    }
  }, [isOpen, cleanupRecordingStreams, pendingImagePreview, recordedPreviewUrl]);

  // Send live typing / recording indicator
  const sendTypingHeartbeat = useCallback(
    (mode: '' | 'typing' | 'recording', force = false) => {
      if (!selectedConvId) return;
      const now = Date.now();
      if (!force && mode !== '' && now - lastTypingSentRef.current < 2500) {
        return;
      }
      lastTypingSentRef.current = now;
      api.sendChatTyping(selectedConvId, mode).catch(() => {});
    },
    [selectedConvId]
  );

  // Keep 'recording' indicator alive every 3s while recording
  useEffect(() => {
    if (!isRecording || !selectedConvId) return;
    sendTypingHeartbeat('recording', true);
    const id = window.setInterval(() => {
      sendTypingHeartbeat('recording', true);
    }, 3000);
    return () => {
      window.clearInterval(id);
      api.sendChatTyping(selectedConvId, '').catch(() => {});
    };
  }, [isRecording, selectedConvId, sendTypingHeartbeat]);

  const handleTextChange = (val: string) => {
    setMessageText(val);
    // Detect trailing @query for instant @mention popup
    const atMatch = val.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1] || '');
    } else {
      setMentionQuery(null);
    }

    if (val.trim()) {
      sendTypingHeartbeat('typing');
      if (typingClearTimerRef.current) window.clearTimeout(typingClearTimerRef.current);
      typingClearTimerRef.current = window.setTimeout(() => {
        sendTypingHeartbeat('', true);
      }, 4500);
    } else {
      sendTypingHeartbeat('', true);
    }
  };

  const handleInsertMention = (label: string, userKey: string | 'ALL') => {
    const replaced = messageText.replace(/(^|\s)@([^\s@]*)$/, `$1@${label} `);
    setMessageText(replaced);
    setMentionQuery(null);
    if (userKey === 'ALL') {
      setPendingMentionsAll(true);
    } else {
      setPendingMentionKeys((prev) => (prev.includes(userKey) ? prev : [...prev, userKey]));
    }
  };

  const resetComposerMeta = () => {
    setReplyingTo(null);
    setRequireAck(false);
    setPendingMentionKeys([]);
    setPendingMentionsAll(false);
    setMentionQuery(null);
  };

  // Start direct chat from Contacts list
  const handleStartDirectChat = async (contact: ChatContact) => {
    try {
      const conv = await api.createDirectConversation(contact.id);
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === conv.id);
        return exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
      });
      setSelectedConvId(conv.id);
      setSidebarTab('chats');
      setMobileShowChat(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر فتح المحادثة المباشرة', 'danger');
    }
  };

  // Create new group
  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupTitle.trim()) {
      addFlashMessage('يرجى إدخال اسم الجروب', 'warning');
      return;
    }
    setCreatingGroup(true);
    try {
      const conv = await api.createGroupConversation(newGroupTitle.trim(), newGroupMembers);
      setConversations((prev) => [conv, ...prev]);
      setSelectedConvId(conv.id);
      setSidebarTab('chats');
      setMobileShowChat(true);
      setShowNewGroupModal(false);
      setNewGroupTitle('');
      setNewGroupMembers([]);
      setGroupMemberSearch('');
      addFlashMessage(`تم إنشاء الجروب «${conv.title}» بنجاح`);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إنشاء الجروب', 'danger');
    } finally {
      setCreatingGroup(false);
    }
  };

  // Group member add/remove/leave
  const handleAddMemberToGroup = async (userId: string) => {
    if (!selectedConvId) return;
    try {
      const updated = await api.addGroupMembers(selectedConvId, [userId]);
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      addFlashMessage('تم إضافة العضو إلى الجروب');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إضافة العضو', 'danger');
    }
  };

  const handleRemoveMemberFromGroup = async (userKey: string) => {
    if (!selectedConvId) return;
    try {
      const updated = await api.removeGroupMember(selectedConvId, userKey);
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      addFlashMessage('تم إزالة العضو من الجروب');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إزالة العضو', 'danger');
    }
  };

  const handleLeaveGroup = async () => {
    if (!selectedConvId) return;
    try {
      await api.leaveGroupConversation(selectedConvId);
      setConversations((prev) => prev.filter((c) => c.id !== selectedConvId));
      setSelectedConvId(null);
      setMessages([]);
      setShowManageMembers(false);
      setMobileShowChat(false);
      addFlashMessage('تمت مغادرة الجروب بنجاح');
      refreshPulse();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر مغادرة الجروب', 'danger');
    }
  };

  const [savingBotAlerts, setSavingBotAlerts] = useState(false);

  const handleToggleBotAlertTopic = async (topic: ChatBotAlertTopic) => {
    if (!selectedConv || selectedConv.conversation_type !== 'group' || !selectedConv.can_manage_members) {
      return;
    }
    const current = selectedConv.auto_alert_topics || [];
    const next: ChatBotAlertTopic[] = current.includes(topic)
      ? current.filter((t) => t !== topic)
      : [...current, topic];
    setSavingBotAlerts(true);
    try {
      const updated = await api.updateChatBotAlerts(selectedConv.id, next);
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      addFlashMessage('تم تحديث تنبيهات 🤖 بوت المصنع التلقائي للجروب');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحديث إعدادات بوت التنبيهات', 'danger');
    } finally {
      setSavingBotAlerts(false);
    }
  };

  // Image selection & Ctrl+V / Cmd+V screenshot paste with browser compression (<=1280px / <=500KB)
  const stageImageFile = async (rawFile: File | Blob) => {
    setIsCompressingImage(true);
    try {
      const compressed = await compressChatImage(rawFile, 1280, 500 * 1024);
      if (pendingImagePreview) URL.revokeObjectURL(pendingImagePreview);
      setPendingImageFile(compressed);
      setPendingImagePreview(URL.createObjectURL(compressed));
    } catch {
      addFlashMessage('تعذر معالجة الصورة المختارة', 'danger');
    } finally {
      setIsCompressingImage(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addFlashMessage('يرجى اختيار ملف صورة صالح (JPG / PNG / WEBP)', 'warning');
      return;
    }
    stageImageFile(file);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          e.preventDefault();
          stageImageFile(blob);
          return;
        }
      }
    }
  };

  const clearPendingImage = () => {
    if (pendingImagePreview) URL.revokeObjectURL(pendingImagePreview);
    setPendingImageFile(null);
    setPendingImagePreview('');
  };

  // Voice recording with MediaRecorder & hard 120s (02:00) auto-stop
  const startVoiceRecording = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      addFlashMessage('المتصفح الحالي لا يدعم تسجيل الصوت (MediaRecorder)', 'danger');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      discardRecordingRef.current = false;
      recordSecondsRef.current = 0;
      setRecordingSeconds(0);

      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        if (recordTimerRef.current !== null) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        setIsRecording(false);

        if (discardRecordingRef.current) {
          audioChunksRef.current = [];
          return;
        }

        const finalType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: finalType });
        const dur = Math.max(1, Math.min(MAX_VOICE_SECONDS, recordSecondsRef.current || 1));
        if (blob.size > 0) {
          if (recordedPreviewUrl) URL.revokeObjectURL(recordedPreviewUrl);
          setRecordedBlob(blob);
          setRecordedDuration(dur);
          setRecordedPreviewUrl(URL.createObjectURL(blob));
        }
      };

      recorder.start(250);
      setIsRecording(true);

      recordTimerRef.current = window.setInterval(() => {
        recordSecondsRef.current += 1;
        setRecordingSeconds(recordSecondsRef.current);
        if (recordSecondsRef.current >= MAX_VOICE_SECONDS) {
          // إيقاف تلقائي فوري عند بلوغ دقيقتين (02:00)
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop();
          }
          addFlashMessage('تم الوصول للحد الأقصى للريكورد (02:00) وإيقاف التسجيل تلقائياً', 'warning');
        }
      }, 1000);
    } catch {
      addFlashMessage('تعذر الوصول للميكروفون. يرجى منح إذن الميكروفون للمتصفح.', 'danger');
    }
  };

  const stopVoiceRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      discardRecordingRef.current = false;
      mediaRecorderRef.current.stop();
    }
  };

  const cancelVoiceRecording = () => {
    discardRecordingRef.current = true;
    cleanupRecordingStreams();
    if (recordedPreviewUrl) URL.revokeObjectURL(recordedPreviewUrl);
    setRecordedBlob(null);
    setRecordedPreviewUrl('');
    setRecordedDuration(0);
    setRecordingSeconds(0);
  };

  const sendRecordedVoice = async () => {
    if (!selectedConvId || !recordedBlob) return;
    setIsSending(true);
    try {
      const clampedDuration = Math.max(1, Math.min(MAX_VOICE_SECONDS, recordedDuration || 1));
      const ext = recordedBlob.type.includes('mp4')
        ? 'm4a'
        : recordedBlob.type.includes('ogg')
          ? 'ogg'
          : 'webm';
      const voiceFile = new File([recordedBlob], `voice-${Date.now()}.${ext}`, {
        type: recordedBlob.type || 'audio/webm'
      });
      const uploaded = await api.uploadChatMedia(voiceFile, 'voice', clampedDuration);
      const sent = await api.sendChatMessage(selectedConvId, {
        message_type: 'voice',
        media_url: uploaded.media_url,
        media_storage_key: uploaded.media_storage_key,
        audio_duration_seconds: clampedDuration,
        reply_to_id: replyingTo?.id ?? null,
        require_ack: requireAck
      });
      setMessages((prev) => [...prev, sent]);
      cancelVoiceRecording();
      resetComposerMeta();
      loadConversationsAndContacts();
      refreshPulse();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إرسال التسجيل الصوتي', 'danger');
    } finally {
      setIsSending(false);
    }
  };

  // Send text, staged image, or staged model card
  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConvId || isSending) return;

    const trimmed = messageText.trim();
    const hasMentionsAll =
      pendingMentionsAll || trimmed.includes('@الكل') || trimmed.toLowerCase().includes('@all');

    if (pendingModel) {
      setIsSending(true);
      try {
        const sent = await api.sendChatMessage(selectedConvId, {
          message_type: 'model_card',
          content: trimmed,
          attached_model_id: pendingModel.id,
          attached_model_snapshot: {
            id: pendingModel.id,
            model_code: pendingModel.model_code,
            image: pendingModel.image || '',
            factory_id: pendingModel.factory_id || null,
            factory_name: pendingModel.factory_name || '',
            status: pendingModel.status,
            model_type: pendingModel.model_type || '',
            description: pendingModel.design_notes || pendingModel.model_type || ''
          },
          reply_to_id: replyingTo?.id ?? null,
          mentioned_user_keys: pendingMentionKeys,
          mentions_all: hasMentionsAll,
          require_ack: requireAck
        });
        setMessages((prev) => [...prev, sent]);
        setMessageText('');
        setPendingModel(null);
        resetComposerMeta();
        sendTypingHeartbeat('', true);
        loadConversationsAndContacts();
        refreshPulse();
      } catch (err: any) {
        addFlashMessage(err?.message || 'تعذر إرسال كارت الموديل', 'danger');
      } finally {
        setIsSending(false);
      }
      return;
    }

    if (pendingImageFile) {
      setIsSending(true);
      try {
        const uploaded = await api.uploadChatMedia(pendingImageFile, 'image');
        const sent = await api.sendChatMessage(selectedConvId, {
          message_type: 'image',
          content: trimmed,
          media_url: uploaded.media_url,
          media_storage_key: uploaded.media_storage_key,
          reply_to_id: replyingTo?.id ?? null,
          mentioned_user_keys: pendingMentionKeys,
          mentions_all: hasMentionsAll,
          require_ack: requireAck
        });
        setMessages((prev) => [...prev, sent]);
        setMessageText('');
        clearPendingImage();
        resetComposerMeta();
        loadConversationsAndContacts();
        refreshPulse();
      } catch (err: any) {
        addFlashMessage(err?.message || 'تعذر رفع وإرسال الصورة', 'danger');
      } finally {
        setIsSending(false);
      }
      return;
    }

    if (!trimmed) return;
    setIsSending(true);
    try {
      const sent = await api.sendChatMessage(selectedConvId, {
        message_type: 'text',
        content: trimmed,
        reply_to_id: replyingTo?.id ?? null,
        mentioned_user_keys: pendingMentionKeys,
        mentions_all: hasMentionsAll,
        require_ack: requireAck
      });
      setMessages((prev) => [...prev, sent]);
      setMessageText('');
      resetComposerMeta();
      sendTypingHeartbeat('', true);
      loadConversationsAndContacts();
      refreshPulse();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إرسال الرسالة', 'danger');
    } finally {
      setIsSending(false);
    }
  };

  // Phase 2 Actions: Mute, Pin, React, Acknowledge, Save, Forward, Open Model, Scroll to Message
  const handleToggleMute = async () => {
    if (!selectedConvId) return;
    try {
      const res = await api.toggleChatConversationMute(selectedConvId);
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedConvId ? { ...c, is_muted: res.is_muted } : c))
      );
      refreshPulse();
      addFlashMessage(
        res.is_muted
          ? '🔕 تم كتم صوت المحادثة (سيظل المنشن @ والرنة يصدران صوتاً)'
          : '🔊 تم إلغاء كتم صوت المحادثة'
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تغيير حالة الكتم', 'danger');
    }
  };

  const handleTogglePin = async (msg: ChatMessage) => {
    try {
      const updated = await api.togglePinChatMessage(msg.id);
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
      setPinnedMessages((prev) => {
        if (updated.is_pinned) {
          return [updated, ...prev.filter((p) => p.id !== updated.id)];
        }
        return prev.filter((p) => p.id !== updated.id);
      });
      setActivePinIndex(0);
      addFlashMessage(updated.is_pinned ? '📌 تم تثبيت الرسالة في المحادثة' : 'تم فك تثبيت الرسالة');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تغيير حالة التثبيت', 'danger');
    }
  };

  const handleReactMessage = async (msg: ChatMessage, emoji: ChatReactionEmoji) => {
    try {
      const res = await api.reactToChatMessage(msg.id, emoji);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, reactions: res.reactions } : m))
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إضافة التفاعل', 'danger');
    }
  };

  const handleAcknowledgeMessage = async (msg: ChatMessage) => {
    try {
      const res = await api.acknowledgeChatMessage(msg.id);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, ...res.message } : m))
      );
      if (ackDetailsMsg && ackDetailsMsg.id === msg.id) {
        setAckDetailsMsg(res.message);
      }
      addFlashMessage('✅ تم تأكيد العلم والتنفيذ بنجاح');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تأكيد العلم', 'warning');
    }
  };

  const handleToggleSaveMessage = async (msg: ChatMessage) => {
    try {
      const res = await api.toggleSaveChatMessage(msg.id);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_saved: res.is_saved } : m))
      );
      if (!res.is_saved) {
        setSavedItems((prev) => prev.filter((item) => item.message.id !== msg.id));
      }
      addFlashMessage(res.is_saved ? '⭐ تم حفظ الرسالة في المحفوظات' : 'تمت إزالة الرسالة من المحفوظات');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ الرسالة', 'danger');
    }
  };

  const handleForwardConfirm = async (targetIds: number[]) => {
    if (!forwardingMsg || targetIds.length === 0) return;
    setIsForwarding(true);
    try {
      const res = await api.forwardChatMessage(forwardingMsg.id, targetIds);
      setForwardingMsg(null);
      addFlashMessage(
        `↗️ تم تحويل الرسالة إلى ${toLatinDigits(res.forwarded_count)} محادثة بنجاح`
      );
      loadConversationsAndContacts();
      if (selectedConvId && targetIds.includes(selectedConvId)) {
        loadMessages(selectedConvId, true);
      }
      refreshPulse();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحويل الرسالة', 'danger');
    } finally {
      setIsForwarding(false);
    }
  };

  const handleOpenModelCard = (snapshot: ChatModelCardSnapshot) => {
    const matched = (models || []).find(
      (m) =>
        m.id === snapshot.id ||
        (snapshot.model_code && m.model_code.toLowerCase() === snapshot.model_code.toLowerCase())
    );
    const targetId = matched?.id || snapshot.id;
    if (onOpenModel && targetId) {
      const navigated = onOpenModel(targetId);
      if (navigated) {
        onClose();
        return;
      }
    }
    setQuickPreviewModel(snapshot);
  };

  const scrollToMessage = (messageId: number) => {
    const el = document.getElementById(`chat-msg-${messageId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgId(messageId);
      window.setTimeout(() => {
        setHighlightedMsgId((cur) => (cur === messageId ? null : cur));
      }, 2200);
    } else {
      addFlashMessage('هذه الرسالة أقدم من الرسائل المعروضة حالياً', 'info');
    }
  };

  // Delete message (2h window for owner, anytime + optional hard delete for Sudo)
  const handleDeleteMessage = async (msg: ChatMessage, hardDelete = false) => {
    try {
      const res = await api.deleteChatMessage(msg.id, hardDelete);
      if (hardDelete || res.hard_deleted) {
        setMessages((prev) => prev.filter((m) => m.id !== msg.id));
        addFlashMessage('تم المسح النهائي للرسالة');
      } else {
        setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...res } : m)));
        addFlashMessage('تم حذف الرسالة');
      }
      setPinnedMessages((prev) => prev.filter((p) => p.id !== msg.id));
      loadConversationsAndContacts();
      refreshPulse();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حذف الرسالة', 'danger');
    }
  };

  // Ring peer with 30-second cooldown
  const handleRingPeer = async () => {
    if (!selectedConvId) return;
    try {
      const res = await api.sendChatRing({ conversation_id: selectedConvId });
      const cooldownSec = Number(res.cooldown_seconds || 30);
      setRingCooldownMap((prev) => ({
        ...prev,
        [selectedConvId]: Date.now() + cooldownSec * 1000
      }));
      addFlashMessage('🔔 تم إرسال الرنة بنجاح!');
    } catch (err: any) {
      const retrySec = Number(err?.data?.retry_after_seconds || 0);
      if (retrySec > 0) {
        setRingCooldownMap((prev) => ({
          ...prev,
          [selectedConvId]: Date.now() + retrySec * 1000
        }));
      }
      addFlashMessage(err?.message || 'تعذر إرسال الرنة حالياً', 'warning');
    }
  };

  const handleEnableBrowserNotifications = async () => {
    const result = await requestBrowserNotificationPermission();
    setNotifPermission(result);
    if (result === 'granted') {
      addFlashMessage('تم تفعيل إشعارات المتصفح للرسائل الواردة');
    } else if (result === 'denied') {
      addFlashMessage('تم حظر الإشعارات من إعدادات المتصفح', 'warning');
    }
  };

  const selectedConv = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) || null,
    [conversations, selectedConvId]
  );

  const filteredConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => {
      const nameMatch = (c.display_name || '').toLowerCase().includes(q);
      const titleMatch = (c.title || '').toLowerCase().includes(q);
      const memberMatch = c.members.some((m) => m.real_name.toLowerCase().includes(q));
      return nameMatch || titleMatch || memberMatch;
    });
  }, [conversations, searchTerm]);

  const filteredContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (u) =>
        u.real_name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
    );
  }, [contacts, searchTerm]);

  const activeTypingText = useMemo(() => {
    if (!selectedConv) return '';
    return typingBannerText(
      typingMap[String(selectedConv.id)],
      selectedConv.conversation_type === 'group'
    );
  }, [selectedConv, typingMap]);

  const ringCooldownRemaining = useMemo(() => {
    if (!selectedConvId) return 0;
    const until = ringCooldownMap[selectedConvId] || 0;
    return Math.max(0, Math.ceil((until - nowTick) / 1000));
  }, [selectedConvId, ringCooldownMap, nowTick]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null || !selectedConv) return [];
    const q = mentionQuery.trim().toLowerCase();
    const list: Array<{ key: string | 'ALL'; label: string; subtitle: string; isOnline?: boolean }> =
      [];
    if (
      selectedConv.conversation_type === 'group' &&
      (!q || 'الكل'.includes(q) || 'all'.includes(q))
    ) {
      list.push({
        key: 'ALL',
        label: 'الكل',
        subtitle: `إشعار جميع أعضاء الجروب (${toLatinDigits(selectedConv.members_count)})`
      });
    }
    for (const m of selectedConv.members) {
      if (m.user_key === myKey) continue;
      if (
        !q ||
        m.real_name.toLowerCase().includes(q) ||
        m.username.toLowerCase().includes(q)
      ) {
        list.push({
          key: m.user_key,
          label: m.real_name,
          subtitle: m.role,
          isOnline: onlineUserKeys.has(m.user_key) || m.is_online
        });
      }
    }
    return list;
  }, [mentionQuery, selectedConv, myKey, onlineUserKeys]);

  const selectedConvMemberNames = useMemo(
    () => (selectedConv ? selectedConv.members.map((m) => m.real_name) : []),
    [selectedConv]
  );

  const selectedConvIsMuted = Boolean(
    selectedConv && (mutedConversationIds.has(selectedConv.id) || selectedConv.is_muted)
  );

  const activePinnedMsg =
    pinnedMessages.length > 0 ? pinnedMessages[activePinIndex % pinnedMessages.length] : null;

  const canDeleteMessageNow = (msg: ChatMessage): boolean => {
    if (msg.is_deleted) return false;
    if (isSudo) return true;
    if (!msg.can_delete || msg.sender_key !== myKey) return false;
    const createdMs = new Date(msg.created_at).getTime();
    if (Number.isNaN(createdMs)) return msg.can_delete;
    return nowTick - createdMs <= TWO_HOURS_MS;
  };

  if (!isOpen) return null;

  const readyTemplates = globalSettings?.internal_message_templates || [];

  const getDirectPeerStatus = (conv: ChatConversation) => {
    const peer = conv.other_member;
    if (!peer) return { isOnline: false, label: 'غير متصل' };
    const isOnline = onlineUserKeys.has(peer.user_key) || peer.is_online;
    const lastSeen = lastSeenMap[peer.user_key] || peer.last_seen_at;
    return {
      isOnline,
      label: isOnline ? 'متصل الآن' : formatLastSeenArabic(lastSeen)
    };
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/70 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-1.5 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="المراسلات والمحادثات الداخلية للمصنع"
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[97vw] sm:w-full max-w-6xl h-[93vh] sm:h-[88vh] max-h-[840px] my-auto shadow-2xl border border-slate-200 dark:border-[#3c4043] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 bg-slate-50/90 dark:bg-[#28292c] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm sm:text-base flex items-center gap-2 flex-wrap">
                <span className="truncate">الشات الداخلي للمصنع</span>
                {totalUnreadCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-600 text-white tabular-nums">
                    {toLatinDigits(totalUnreadCount)} غير مقروءة
                  </span>
                )}
                {unreadMentionsCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500 text-white tabular-nums">
                    @ {toLatinDigits(unreadMentionsCount)} منشن
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] truncate">
                محادثات مباشرة، جروبات، كروت موديلات، منشن @، تأكيد علم، محفوظات، ورنة فورية
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {notifPermission !== 'unsupported' && notifPermission !== 'granted' && (
              <button
                type="button"
                onClick={handleEnableBrowserNotifications}
                title="تفعيل إشعارات المتصفح عند وصول رسالة وأنت في تاب آخر"
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold transition cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>تفعيل إشعارات المتصفح</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق نافذة الرسائل"
              title="إغلاق (Esc)"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border border-rose-200 dark:border-rose-800/60 hover:border-rose-600 font-bold text-xs cursor-pointer transition"
            >
              <X className="w-4 h-4" />
              <span>إغلاق</span>
            </button>
          </div>
        </div>

        {/* Main 2-Column Body (RTL: Sidebar Right, Chat Left) */}
        <div className="flex-1 flex overflow-hidden min-h-0">
          {/* Right Sidebar: Conversations / Contacts / Sudo Deleted Audit */}
          <div
            className={`${
              mobileShowChat ? 'hidden md:flex' : 'flex'
            } w-full md:w-84 lg:w-90 border-e border-slate-200 dark:border-[#3c4043] flex-col bg-slate-50/70 dark:bg-[#1e1f20]/90 shrink-0 min-h-0`}
          >
            {/* Sidebar Action Buttons */}
            <div className="p-3 bg-white dark:bg-[#1e1f20] border-b border-slate-200 dark:border-[#3c4043] space-y-2.5 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNewGroupModal(true)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-xs transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>➕ جروب جديد</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarTab(sidebarTab === 'contacts' ? 'chats' : 'contacts')}
                  className={`px-3 py-2 rounded-xl border text-xs font-bold transition cursor-pointer ${
                    sidebarTab === 'contacts'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]'
                  }`}
                >
                  {sidebarTab === 'contacts' ? 'المحادثات' : 'محادثة جديدة'}
                </button>
              </div>

              {/* Navigation Pills: Chats, Contacts, Saved, and Sudo Deleted Audit */}
              <div className="flex flex-wrap items-center gap-1 bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setSidebarTab('chats')}
                  className={`flex-1 py-1.5 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-black transition cursor-pointer whitespace-nowrap ${
                    sidebarTab === 'chats'
                      ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-indigo-300 shadow-2xs'
                      : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                  }`}
                >
                  المحادثات ({toLatinDigits(conversations.length)})
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarTab('contacts')}
                  className={`flex-1 py-1.5 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-black transition cursor-pointer whitespace-nowrap ${
                    sidebarTab === 'contacts'
                      ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-indigo-300 shadow-2xs'
                      : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                  }`}
                >
                  المستخدمون ({toLatinDigits(contacts.length)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSidebarTab('saved');
                    setMobileShowChat(true);
                  }}
                  className={`flex-1 py-1.5 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-black transition cursor-pointer whitespace-nowrap ${
                    sidebarTab === 'saved'
                      ? 'bg-amber-500 text-white shadow-2xs'
                      : 'text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50'
                  }`}
                >
                  ⭐ المحفوظات
                </button>
                {isSudo && (
                  <button
                    type="button"
                    onClick={() => {
                      setSidebarTab('deleted_audit');
                      setMobileShowChat(true);
                    }}
                    className={`flex-1 py-1.5 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-black transition cursor-pointer whitespace-nowrap ${
                      sidebarTab === 'deleted_audit'
                        ? 'bg-rose-600 text-white shadow-2xs'
                        : 'text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50'
                    }`}
                  >
                    سجل المحذوفات
                  </button>
                )}
              </div>

              {sidebarTab !== 'deleted_audit' && sidebarTab !== 'saved' && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder={
                      sidebarTab === 'contacts' ? 'ابحث عن مستخدم لبدء محادثة...' : 'بحث في المحادثات والجروبات...'
                    }
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full ps-8 pe-3 py-1.5 bg-slate-100 dark:bg-[#28292c] rounded-xl text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 text-slate-900 dark:text-[#e3e3e3]"
                  />
                </div>
              )}
            </div>

            {/* Sidebar List */}
            <div className="flex-1 overflow-y-auto p-2 space-y-1.5 min-h-0">
              {sidebarTab === 'contacts' ? (
                filteredContacts.length > 0 ? (
                  filteredContacts.map((contact) => {
                    const isOnline = onlineUserKeys.has(contact.user_key) || contact.is_online;
                    const lastSeen = lastSeenMap[contact.user_key] || contact.last_seen_at;
                    return (
                      <button
                        key={contact.id}
                        type="button"
                        onClick={() => handleStartDirectChat(contact)}
                        className="w-full text-start p-2.5 rounded-2xl bg-white dark:bg-[#1e1f20] hover:bg-indigo-50/70 dark:hover:bg-indigo-950/50 border border-slate-200/80 dark:border-[#3c4043] transition flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="relative shrink-0">
                            <UserAvatar
                              src={contact.avatar}
                              name={contact.real_name}
                              username={contact.username}
                              sizeClass="w-10 h-10 text-xs"
                              roundedClass="rounded-xl"
                              fallbackClassName="bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-black"
                            />
                            <span
                              className={`absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-[#1e1f20] ${
                                isOnline ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-[#3c4043]'
                              }`}
                            />
                          </div>
                          <div className="min-w-0">
                            <h4 className="font-extrabold text-xs text-slate-900 dark:text-[#e3e3e3] truncate">
                              {contact.real_name}
                            </h4>
                            <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] truncate">
                              {isOnline ? '🟢 متصل الآن' : `⚪ ${formatLastSeenArabic(lastSeen)}`}
                            </p>
                          </div>
                        </div>
                        <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 px-2 py-0.5 rounded-full shrink-0">
                          محادثة
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <p className="text-center text-xs text-slate-400 py-8">
                    لا يوجد مستخدمون مطابقون للبحث.
                  </p>
                )
              ) : loadingConvs && conversations.length === 0 ? (
                <p className="text-center text-xs text-slate-400 py-8">جاري تحميل المحادثات...</p>
              ) : filteredConversations.length > 0 ? (
                filteredConversations.map((conv) => {
                  const isSelected = conv.id === selectedConvId && sidebarTab === 'chats';
                  const isGroup = conv.conversation_type === 'group';
                  const unread = perConversationUnread[String(conv.id)] ?? conv.unread_count ?? 0;
                  const unreadMentions =
                    perConversationMentions[String(conv.id)] ?? conv.unread_mentions_count ?? 0;
                  const isMutedConv = mutedConversationIds.has(conv.id) || Boolean(conv.is_muted);
                  const liveTyping = typingBannerText(typingMap[String(conv.id)], isGroup);
                  const peerStatus = !isGroup ? getDirectPeerStatus(conv) : null;

                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => {
                        setSidebarTab('chats');
                        setSelectedConvId(conv.id);
                        setMobileShowChat(true);
                      }}
                      className={`w-full text-start p-2.5 rounded-2xl transition flex items-center justify-between gap-2 cursor-pointer border ${
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-white dark:bg-[#1e1f20] hover:bg-slate-100/80 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border-slate-200/80 dark:border-[#3c4043]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="relative shrink-0">
                          {isGroup ? (
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center font-black text-xs ${
                                isSelected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300'
                              }`}
                            >
                              <Users className="w-4 h-4" />
                            </div>
                          ) : (
                            <UserAvatar
                              src={conv.other_member?.avatar}
                              name={conv.display_name}
                              username={conv.other_member?.username}
                              sizeClass="w-10 h-10 text-xs"
                              roundedClass="rounded-xl"
                              fallbackClassName={
                                isSelected
                                  ? 'bg-white/20 text-white font-black'
                                  : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-black'
                              }
                            />
                          )}
                          {!isGroup && peerStatus && (
                            <span
                              title={peerStatus.label}
                              className={`absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full border-2 ${
                                isSelected ? 'border-indigo-600' : 'border-white dark:border-[#1e1f20]'
                              } ${peerStatus.isOnline ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-[#3c4043]'}`}
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <h4 className="font-extrabold text-xs truncate flex items-center gap-1">
                              <span className="truncate">{conv.display_name}</span>
                              {isMutedConv && (
                                <BellOff
                                  className={`w-3 h-3 shrink-0 ${
                                    isSelected ? 'text-indigo-200' : 'text-slate-400'
                                  }`}
                                  aria-label="محادثة مكتومة"
                                />
                              )}
                            </h4>
                            {conv.last_message?.created_at && (
                              <span
                                className={`text-[9px] font-bold tabular-nums shrink-0 ${
                                  isSelected ? 'text-indigo-200' : 'text-slate-400'
                                }`}
                              >
                                {formatLatinTime(conv.last_message.created_at, {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                            )}
                          </div>

                          {liveTyping ? (
                            <p
                              className={`text-[10px] font-black truncate animate-pulse ${
                                isSelected ? 'text-amber-200' : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              {liveTyping}
                            </p>
                          ) : (
                            <p
                              className={`text-[10px] truncate ${
                                isSelected ? 'text-indigo-100' : 'text-slate-500 dark:text-[#9aa0a6]'
                              }`}
                            >
                              {conv.last_message
                                ? conv.last_message.preview
                                : isGroup
                                  ? `${toLatinDigits(conv.members_count)} أعضاء`
                                  : peerStatus?.isOnline
                                    ? '🟢 متصل الآن'
                                    : `⚪ ${peerStatus?.label || ''}`}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {unreadMentions > 0 && (
                          <span
                            title={`لديك ${toLatinDigits(unreadMentions)} منشن جديد`}
                            className="min-w-[20px] h-[20px] px-1.5 bg-amber-500 text-white rounded-full text-[10px] font-black flex items-center justify-center shadow-xs tabular-nums"
                          >
                            @
                          </span>
                        )}
                        {unread > 0 && (
                          <span
                            className={`min-w-[20px] h-[20px] px-1.5 rounded-full text-[10px] font-black flex items-center justify-center shadow-xs tabular-nums ${
                              isMutedConv
                                ? 'bg-slate-400 text-white'
                                : 'bg-rose-600 text-white'
                            }`}
                          >
                            {toLatinDigits(unread)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              ) : (
                <div className="text-center py-10 px-4 space-y-2">
                  <MessageSquare className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto stroke-1" />
                  <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">لا توجد محادثات بعد</p>
                  <button
                    type="button"
                    onClick={() => setSidebarTab('contacts')}
                    className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[11px] font-black hover:bg-indigo-100 dark:hover:bg-indigo-950/70 transition cursor-pointer"
                  >
                    ابدأ محادثة مع زميل الآن
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Left Main Area: Either Sudo Deleted Audit Panel OR Active Conversation */}
          <div
            className={`${
              mobileShowChat ? 'flex' : 'hidden md:flex'
            } flex-1 flex-col bg-white dark:bg-[#1e1f20] overflow-hidden min-h-0`}
          >
            {sidebarTab === 'saved' ? (
              /* ----------------- SAVED MESSAGES PANEL (⭐ المحفوظات) ----------------- */
              <div className="flex-1 flex flex-col min-h-0">
                <div className="p-3.5 sm:px-5 border-b border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/40 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSidebarTab('chats');
                        setMobileShowChat(false);
                      }}
                      className="md:hidden p-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <Star className="w-5 h-5 text-amber-500 fill-amber-400 shrink-0" />
                    <div>
                      <h4 className="font-black text-amber-950 dark:text-amber-200 text-sm">
                        ⭐ الرسائل المحفوظة ({toLatinDigits(savedItems.length)})
                      </h4>
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        جميع الرسائل والقرارات وكروت الموديلات التي حفظتها بنجمة من كل المحادثات.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={loadSavedMessages}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-xs font-bold cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingSaved ? 'animate-spin' : ''}`} />
                    <span>تحديث</span>
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/60 dark:bg-[#28292c] min-h-0">
                  {loadingSaved ? (
                    <p className="text-center text-xs text-slate-500 dark:text-[#9aa0a6] py-10">
                      جاري تحميل المحفوظات...
                    </p>
                  ) : savedItems.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center py-12 text-slate-400">
                      <Star className="w-12 h-12 text-slate-300 dark:text-[#8e918f] mb-2 stroke-1" />
                      <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        لا توجد رسائل محفوظة بعد.
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        مرّر الماوس على أي رسالة واضغط على أيقونة النجمة ⭐ لحفظها هنا.
                      </p>
                    </div>
                  ) : (
                    savedItems.map((entry) => {
                      const sm = entry.message;
                      return (
                        <div
                          key={entry.id}
                          className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-amber-200/80 dark:border-amber-800/60 p-3.5 shadow-2xs space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-b border-slate-100 dark:border-[#3c4043] pb-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-black">
                                {entry.conversation_title}
                              </span>
                              <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">{sm.sender_name}</span>
                              <span className="text-slate-400 tabular-nums">
                                {sm.created_at ? formatLatinDateTime(sm.created_at) : '—'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSidebarTab('chats');
                                  setSelectedConvId(entry.conversation_id);
                                  setMobileShowChat(true);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-600 text-indigo-700 dark:text-indigo-300 hover:text-white text-[10px] font-black transition cursor-pointer"
                              >
                                فتح المحادثة
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleSaveMessage(sm)}
                                className="px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-amber-700 dark:text-amber-300 hover:text-rose-700 dark:hover:text-rose-300 text-[10px] font-bold transition cursor-pointer"
                                title="إزالة من المحفوظات"
                              >
                                إزالة ⭐
                              </button>
                            </div>
                          </div>

                          {sm.message_type === 'model_card' && sm.attached_model_snapshot && (
                            <ChatModelCardBubble
                              snapshot={sm.attached_model_snapshot}
                              isMine={false}
                              onOpenModel={handleOpenModelCard}
                            />
                          )}

                          {sm.message_type === 'image' && sm.media_url && (
                            <button
                              type="button"
                              onClick={() => setFullscreenImageUrl(resolveChatMediaUrl(sm.media_url))}
                              className="inline-block rounded-xl overflow-hidden border border-slate-200 dark:border-[#3c4043] cursor-pointer"
                            >
                              <ChatAuthImage
                                src={sm.media_url}
                                alt="صورة محفوظة"
                                className="max-h-48 object-contain"
                              />
                            </button>
                          )}

                          {sm.message_type === 'voice' && sm.media_url && (
                            <div className="max-w-xs bg-slate-100 dark:bg-[#28292c] rounded-xl p-2">
                              <VoiceMessagePlayer
                                src={sm.media_url}
                                durationSeconds={sm.audio_duration_seconds}
                                isMine={false}
                              />
                            </div>
                          )}

                          {sm.content && (
                            <p className="text-xs font-semibold text-slate-800 dark:text-[#e3e3e3] whitespace-pre-wrap">
                              {sm.content}
                            </p>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : sidebarTab === 'deleted_audit' && isSudo ? (
              /* ----------------- SUDO DELETED AUDIT PANEL (48H) ----------------- */
              <div className="flex-1 flex flex-col min-h-0">
                <div className="p-3.5 sm:px-5 border-b border-rose-200 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/40 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSidebarTab('chats');
                        setMobileShowChat(false);
                      }}
                      className="md:hidden p-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
                    <div>
                      <h4 className="font-black text-rose-900 dark:text-rose-200 text-sm">
                        سجل المحذوفات (مهلة المراجعة 48 ساعة) — Sudo فقط
                      </h4>
                      <p className="text-[11px] text-rose-700 dark:text-rose-300">
                        تُمسح هذه الرسائل وملفات الوسائط الخاصة بها من R2 نهائياً وتلقائياً بعد مرور 48 ساعة من الحذف.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={loadDeletedAudit}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-bold cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                    <span>تحديث</span>
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/60 dark:bg-[#28292c] min-h-0">
                  {loadingAudit ? (
                    <p className="text-center text-xs text-slate-500 dark:text-[#9aa0a6] py-10">
                      جاري تحميل سجل المحذوفات...
                    </p>
                  ) : deletedAuditItems.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center py-12 text-slate-400">
                      <ShieldAlert className="w-12 h-12 text-slate-300 dark:text-[#8e918f] mb-2 stroke-1" />
                      <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        لا توجد رسائل محذوفة خلال آخر 48 ساعة.
                      </p>
                    </div>
                  ) : (
                    deletedAuditItems.map((item) => (
                      <div
                        key={item.id}
                        className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-rose-200/80 dark:border-rose-800/60 p-3.5 shadow-2xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-b border-slate-100 dark:border-[#3c4043] pb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-black">
                              {item.conversation_title}
                            </span>
                            <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                              المرسل: {item.sender_name}
                            </span>
                            <span className="text-rose-700 dark:text-rose-300 font-bold">
                              حذفها: {item.deleted_by_name || '—'}
                            </span>
                          </div>
                          <span className="px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-black tabular-nums">
                            متبقي {toLatinDigits(item.remaining_hours)} ساعة قبل المسح النهائي
                          </span>
                        </div>

                        {item.original_content && (
                          <p className="text-xs font-semibold text-slate-800 dark:text-[#e3e3e3] whitespace-pre-wrap bg-slate-50 dark:bg-[#28292c]/80 p-2.5 rounded-xl">
                            {item.original_content}
                          </p>
                        )}

                        {item.message_type === 'model_card' && item.attached_model_snapshot && (
                          <ChatModelCardBubble
                            snapshot={item.attached_model_snapshot}
                            isMine={false}
                            onOpenModel={handleOpenModelCard}
                          />
                        )}

                        {item.message_type === 'image' && item.media_url && (
                          <button
                            type="button"
                            onClick={() => setFullscreenImageUrl(resolveChatMediaUrl(item.media_url))}
                            className="inline-block rounded-xl overflow-hidden border border-slate-200 dark:border-[#3c4043] cursor-pointer"
                          >
                            <ChatAuthImage
                              src={item.media_url}
                              alt="صورة محذوفة للمراجعة"
                              className="max-h-48 object-contain"
                            />
                          </button>
                        )}

                        {item.message_type === 'voice' && item.media_url && (
                          <div className="max-w-xs bg-slate-100 dark:bg-[#28292c] rounded-xl p-2">
                            <VoiceMessagePlayer
                              src={item.media_url}
                              durationSeconds={item.audio_duration_seconds}
                              isMine={false}
                            />
                          </div>
                        )}

                        <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
                          <span>
                            أُرسلت: {item.created_at ? formatLatinDateTime(item.created_at) : '—'}
                          </span>
                          <span>
                            حُذفت: {item.deleted_at ? formatLatinDateTime(item.deleted_at) : '—'}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : selectedConv ? (
              /* ----------------- ACTIVE CONVERSATION AREA ----------------- */
              <>
                {/* Conversation Header */}
                <div className="px-3.5 sm:px-5 py-3 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 bg-white dark:bg-[#1e1f20] shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobileShowChat(false)}
                      className="md:hidden p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3]"
                      aria-label="العودة لقائمة المحادثات"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    {selectedConv.conversation_type === 'group' ? (
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center font-black text-xs shrink-0 bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300">
                        <Users className="w-5 h-5" />
                      </div>
                    ) : (
                      <UserAvatar
                        src={selectedConv.other_member?.avatar}
                        name={selectedConv.display_name}
                        username={selectedConv.other_member?.username}
                        sizeClass="w-10 h-10 text-xs"
                        roundedClass="rounded-xl"
                        fallbackClassName="bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 font-black"
                      />
                    )}

                    <div className="min-w-0">
                      <h4 className="font-black text-slate-900 dark:text-[#e3e3e3] text-xs sm:text-sm truncate">
                        {selectedConv.display_name}
                      </h4>
                      {activeTypingText ? (
                        <p className="text-[11px] font-black text-emerald-600 dark:text-emerald-400 animate-pulse truncate">
                          {activeTypingText}
                        </p>
                      ) : selectedConv.conversation_type === 'group' ? (
                        <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold truncate">
                          👥 جروب • {toLatinDigits(selectedConv.members_count)} أعضاء
                        </p>
                      ) : (
                        (() => {
                          const st = getDirectPeerStatus(selectedConv);
                          return (
                            <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold truncate">
                              {st.isOnline ? '🟢 متصل الآن' : `⚪ ${st.label}`}
                            </p>
                          );
                        })()
                      )}
                    </div>
                  </div>

                  {/* Header Right Controls: Search + Media Drawer + Mute + Ring/Manage Members */}
                  <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setShowInChatSearch((v) => {
                          const next = !v;
                          if (!next && inChatSearchQuery.trim() && selectedConvId) {
                            setInChatSearchQuery('');
                            loadMessages(selectedConvId, false, '');
                          }
                          return next;
                        });
                      }}
                      title="بحث في رسائل المحادثة"
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                        showInChatSearch
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 dark:bg-[#28292c]/80 hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span className="hidden lg:inline">بحث</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowMediaDrawer((v) => !v)}
                      title="درج الوسائط والموديلات (صور / ريكوردات / موديلات)"
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                        showMediaDrawer
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 dark:bg-[#28292c]/80 hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span className="hidden lg:inline">الوسائط</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleMute}
                      title={
                        selectedConvIsMuted
                          ? 'إلغاء كتم صوت المحادثة'
                          : 'كتم صوت المحادثة (يبقى المنشن @ والرنة مفعّلين)'
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                        selectedConvIsMuted
                          ? 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60'
                          : 'bg-slate-50 dark:bg-[#28292c]/80 hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      {selectedConvIsMuted ? (
                        <BellOff className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden xl:inline">
                        {selectedConvIsMuted ? 'إلغاء الكتم' : 'كتم'}
                      </span>
                    </button>

                    {selectedConv.conversation_type === 'direct' ? (
                      <button
                        type="button"
                        onClick={handleRingPeer}
                        disabled={ringCooldownRemaining > 0}
                        title="إرسال رنة تنبيه فورية للطرف الآخر (Cooldown 30 ثانية)"
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black border transition cursor-pointer tabular-nums ${
                          ringCooldownRemaining > 0
                            ? 'bg-slate-100 dark:bg-[#28292c] text-slate-400 border-slate-200 dark:border-[#3c4043] cursor-not-allowed'
                            : 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-500 text-amber-800 dark:text-amber-300 hover:text-white border-amber-300 dark:border-amber-800/60 shadow-2xs'
                        }`}
                      >
                        <BellRing className="w-3.5 h-3.5" />
                        <span>
                          {ringCooldownRemaining > 0
                            ? `انتظر ${toLatinDigits(ringCooldownRemaining)}s`
                            : '🔔 رن عليه'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowManageMembers((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-950/70 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 text-xs font-black transition cursor-pointer"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">إدارة الأعضاء</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline In-Chat Search Bar */}
                {showInChatSearch && (
                  <div className="px-3.5 py-2 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-200 dark:border-indigo-800/60 flex items-center gap-2 shrink-0">
                    <Search className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <input
                      type="text"
                      autoFocus
                      value={inChatSearchQuery}
                      onChange={(e) => setInChatSearchQuery(e.target.value)}
                      placeholder="ابحث داخل رسائل هذه المحادثة أو كود الموديل..."
                      className="flex-1 bg-white dark:bg-[#28292c] px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800/60 text-xs font-semibold focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                    />
                    {inChatSearchQuery.trim() && (
                      <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300 tabular-nums shrink-0">
                        {toLatinDigits(messages.length)} نتيجة
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowInChatSearch(false);
                        setInChatSearchQuery('');
                        if (selectedConvId) loadMessages(selectedConvId, false, '');
                      }}
                      className="p-1 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Media & Models Drawer */}
                {showMediaDrawer && (
                  <ChatMediaDrawer
                    media={convMedia}
                    loading={loadingMedia}
                    onOpenImage={(url) => setFullscreenImageUrl(url)}
                    onOpenModel={handleOpenModelCard}
                    onClose={() => setShowMediaDrawer(false)}
                  />
                )}

                {/* Pinned Messages Bar (📌) */}
                {activePinnedMsg && (
                  <div className="px-3.5 py-2 bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => scrollToMessage(activePinnedMsg.id)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-start cursor-pointer group"
                    >
                      <Pin className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[10px] font-black text-amber-800 dark:text-amber-300">
                          <span>رسالة مثبتة</span>
                          {pinnedMessages.length > 1 && (
                            <span className="tabular-nums text-amber-600 dark:text-amber-400">
                              ({toLatinDigits((activePinIndex % pinnedMessages.length) + 1)} /{' '}
                              {toLatinDigits(pinnedMessages.length)})
                            </span>
                          )}
                          {activePinnedMsg.pinned_by_name && (
                            <span className="text-amber-600 dark:text-amber-400 font-semibold truncate">
                              • بواسطة {activePinnedMsg.pinned_by_name}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-bold text-slate-800 dark:text-[#e3e3e3] truncate group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition">
                          {activePinnedMsg.message_type === 'model_card'
                            ? `🏷️ موديل ${toLatinDigits(activePinnedMsg.attached_model_snapshot?.model_code || '')}`
                            : activePinnedMsg.content ||
                              (activePinnedMsg.message_type === 'image' ? '🖼️ صورة' : '🎤 رسالة صوتية')}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {pinnedMessages.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setActivePinIndex((i) => (i + 1) % pinnedMessages.length)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-[#1e1f20] hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black text-amber-800 dark:text-amber-300 cursor-pointer"
                          title="الرسالة المثبتة التالية"
                        >
                          التالي
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleTogglePin(activePinnedMsg)}
                        title="فك التثبيت"
                        className="p-1 rounded-lg hover:bg-amber-200/60 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Group Members Manager Drawer */}
                {showManageMembers && selectedConv.conversation_type === 'group' && (
                  <div className="p-3.5 bg-violet-50/70 dark:bg-violet-950/40 border-b border-violet-200 dark:border-violet-800/60 space-y-3 shrink-0 max-h-60 overflow-y-auto">
                    <div className="flex items-center justify-between gap-2">
                      <h5 className="text-xs font-black text-violet-900 dark:text-violet-200">
                        أعضاء الجروب ({toLatinDigits(selectedConv.members_count)})
                      </h5>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleLeaveGroup}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border border-rose-200 dark:border-rose-800/60 text-[11px] font-bold transition cursor-pointer"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>مغادرة الجروب</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowManageMembers(false)}
                          className="p-1 rounded-lg hover:bg-violet-100 dark:hover:bg-violet-950/70 text-violet-700 dark:text-violet-300 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {selectedConv.members.map((m) => (
                        <div
                          key={m.user_key}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-[#1e1f20] border border-violet-200 dark:border-violet-800/60 text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3]"
                        >
                          <UserAvatar
                            src={m.avatar}
                            name={m.real_name}
                            username={m.username}
                            sizeClass="w-5 h-5 text-[9px]"
                            fallbackClassName="bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 font-black"
                          />
                          <span
                            className={`w-2 h-2 rounded-full ${
                              onlineUserKeys.has(m.user_key) ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-[#3c4043]'
                            }`}
                          />
                          <span>{m.real_name}</span>
                          {m.is_admin && (
                            <span className="text-[9px] px-1.5 py-0.2 bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 rounded-full">
                              مشرف
                            </span>
                          )}
                          {selectedConv.can_manage_members && m.user_key !== myKey && (
                            <button
                              type="button"
                              onClick={() => handleRemoveMemberFromGroup(m.user_key)}
                              title="إزالة من الجروب"
                              className="text-rose-500 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    {selectedConv.can_manage_members && (
                      <div className="space-y-1.5 pt-1 border-t border-violet-200/70 dark:border-violet-800/60">
                        <input
                          type="text"
                          value={addMemberQuery}
                          onChange={(e) => setAddMemberQuery(e.target.value)}
                          placeholder="ابحث لإضافة عضو جديد للجروب..."
                          className="w-full px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-violet-200 dark:border-violet-800/60 text-xs font-semibold focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                        />
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {contacts
                            .filter(
                              (c) =>
                                !selectedConv.members.some((m) => m.user_key === c.user_key) &&
                                (!addMemberQuery.trim() ||
                                  c.real_name.toLowerCase().includes(addMemberQuery.toLowerCase()))
                            )
                            .map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => handleAddMemberToGroup(c.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-600 text-indigo-700 dark:text-indigo-300 hover:text-white border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold transition cursor-pointer"
                              >
                                <UserPlus className="w-3 h-3" />
                                <span>{c.real_name}</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}

                    {/* إعدادات 🤖 بوت المصنع التلقائي للجروب */}
                    <div className="pt-2 border-t border-violet-200/70 dark:border-violet-800/60 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                          <span>🤖</span>
                          <span>بوت المصنع التلقائي (تنبيهات فورية في الجروب)</span>
                        </span>
                        {!selectedConv.can_manage_members && (
                          <span className="text-[10px] font-bold text-slate-400">للمشرف فقط</span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                        {CHAT_BOT_ALERT_TOPIC_META.map((item) => {
                          const enabled = (selectedConv.auto_alert_topics || []).includes(item.key);
                          return (
                            <button
                              key={item.key}
                              type="button"
                              disabled={!selectedConv.can_manage_members || savingBotAlerts}
                              onClick={() => handleToggleBotAlertTopic(item.key)}
                              className={`text-right px-2.5 py-2 rounded-xl border text-[11px] transition flex items-start justify-between gap-2 ${
                                enabled
                                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 text-amber-950 dark:text-amber-200 shadow-2xs'
                                  : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-amber-300 dark:hover:border-amber-700'
                              } ${
                                selectedConv.can_manage_members
                                  ? 'cursor-pointer'
                                  : 'opacity-75 cursor-default'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="font-black flex items-center gap-1">
                                  <span>{item.emoji}</span>
                                  <span className="truncate">{item.label}</span>
                                </div>
                                <p className="text-[9.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5 leading-snug">
                                  {item.description}
                                </p>
                              </div>
                              <span
                                className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-black ${
                                  enabled
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-200 dark:bg-[#323438] text-slate-500 dark:text-[#9aa0a6]'
                                }`}
                              >
                                {enabled ? 'مفعّل' : 'متوقف'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Messages Feed */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/80 dark:bg-black/70 min-h-0">
                  {loadingMsgs && messages.length === 0 ? (
                    <p className="text-center text-xs text-slate-400 py-10">
                      جاري تحميل الرسائل...
                    </p>
                  ) : messages.length > 0 ? (
                    messages.map((msg) => {
                      const isBot = Boolean(msg.is_bot || msg.sender_key === 'system-bot');
                      const isMe = !isBot && msg.sender_key === myKey;
                      const showDelete = canDeleteMessageNow(msg);
                      const isHighlighted = highlightedMsgId === msg.id;
                      const readByNames = msg.read_by_names || [];
                      const readByCount = msg.read_by_count || 0;
                      const isReadByAll = Boolean(msg.is_read_by_all);
                      const isGroupConv = selectedConv.conversation_type === 'group';
                      const reactions = msg.reactions || [];

                      return (
                        <div
                          key={msg.id}
                          id={`chat-msg-${msg.id}`}
                          className={`group/msg flex flex-col rounded-2xl transition-colors duration-500 ${
                            isMe ? 'items-start' : 'items-end'
                          } ${isHighlighted ? 'bg-amber-100/80 dark:bg-amber-950/50 p-1.5 -m-1.5' : ''}`}
                        >
                          {/* Sender + Time + Hover Action Bar */}
                          <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-bold text-slate-400 mb-0.5 px-1">
                            {isBot ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60 font-black text-[10px]">
                                <span>🤖</span>
                                <span>بوت المصنع</span>
                                <span className="text-[9px] font-bold text-amber-700 dark:text-amber-300 bg-white/80 dark:bg-[#1e1f20]/80 px-1.5 rounded-full">
                                  تنبيه تلقائي
                                </span>
                              </span>
                            ) : (
                              <span className="text-slate-600 dark:text-[#c4c7c5]">{isMe ? 'أنت' : msg.sender_name}</span>
                            )}
                            <span className="tabular-nums">
                              {formatLatinTime(msg.created_at, {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>

                            {/* Read receipts (✓ / ✓✓) for my own sent messages */}
                            {isMe && !msg.is_deleted && (
                              <span className="relative inline-flex items-center">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (readByNames.length > 0) {
                                      setReadReceiptPopoverId((cur) =>
                                        cur === msg.id ? null : msg.id
                                      );
                                    }
                                  }}
                                  title={
                                    readByNames.length > 0
                                      ? `قرأها: ${readByNames.join('، ')}`
                                      : 'تم الإرسال'
                                  }
                                  className={`inline-flex items-center gap-0.5 cursor-pointer ${
                                    isReadByAll || readByCount > 0
                                      ? 'text-sky-600 dark:text-sky-400'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {isReadByAll || readByCount > 0 ? (
                                    <CheckCheck className="w-3.5 h-3.5" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5" />
                                  )}
                                  {isGroupConv && readByCount > 0 && (
                                    <span className="text-[9px] font-black tabular-nums">
                                      {toLatinDigits(readByCount)}
                                    </span>
                                  )}
                                </button>

                                {readReceiptPopoverId === msg.id && readByNames.length > 0 && (
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="absolute bottom-full start-0 mb-1 z-30 min-w-[160px] max-w-[230px] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] rounded-xl p-2 shadow-lg text-[10px]"
                                  >
                                    <p className="font-black text-indigo-600 dark:text-sky-400 mb-1">
                                      قرأها ({toLatinDigits(readByNames.length)}):
                                    </p>
                                    <p className="leading-relaxed text-slate-700 dark:text-[#e3e3e3]">
                                      {readByNames.join('، ')}
                                    </p>
                                  </div>
                                )}
                              </span>
                            )}

                            {/* Clean Hover Action Toolbar */}
                            {!msg.is_deleted && (
                              <div className="inline-flex items-center gap-0.5 bg-white/95 dark:bg-[#28292c]/95 border border-slate-200 dark:border-[#3c4043] rounded-full px-1.5 py-0.5 shadow-2xs opacity-100 sm:opacity-0 sm:group-hover/msg:opacity-100 focus-within:opacity-100 transition">
                                <button
                                  type="button"
                                  onClick={() => setReplyingTo(msg)}
                                  title="رد على الرسالة"
                                  className="p-0.5 rounded-full hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-600 dark:text-[#c4c7c5] hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                                >
                                  <Reply className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setForwardingMsg(msg)}
                                  title="تحويل الرسالة"
                                  className="p-0.5 rounded-full hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-600 dark:text-[#c4c7c5] hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                                >
                                  <Forward className="w-3 h-3" />
                                </button>
                                <span className="w-px h-3 bg-slate-200 dark:bg-[#323438] mx-0.5" />
                                {REACTION_EMOJIS.map((em) => (
                                  <button
                                    key={em}
                                    type="button"
                                    onClick={() => handleReactMessage(msg, em)}
                                    title={`تفاعل ${em}`}
                                    className="px-0.5 text-[11px] hover:scale-125 transition cursor-pointer leading-none"
                                  >
                                    {em}
                                  </button>
                                ))}
                                <span className="w-px h-3 bg-slate-200 dark:bg-[#323438] mx-0.5" />
                                <button
                                  type="button"
                                  onClick={() => handleTogglePin(msg)}
                                  title={msg.is_pinned ? 'فك تثبيت الرسالة' : 'تثبيت الرسالة'}
                                  className={`p-0.5 rounded-full hover:bg-amber-50 dark:hover:bg-amber-950/50 cursor-pointer ${
                                    msg.is_pinned
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-slate-500 dark:text-[#9aa0a6] hover:text-amber-600 dark:hover:text-amber-300'
                                  }`}
                                >
                                  <Pin className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleSaveMessage(msg)}
                                  title={msg.is_saved ? 'إزالة من المحفوظات' : 'حفظ بنجمة ⭐'}
                                  className={`p-0.5 rounded-full hover:bg-amber-50 dark:hover:bg-amber-950/50 cursor-pointer ${
                                    msg.is_saved
                                      ? 'text-amber-500'
                                      : 'text-slate-500 dark:text-[#9aa0a6] hover:text-amber-500'
                                  }`}
                                >
                                  <Star
                                    className={`w-3 h-3 ${msg.is_saved ? 'fill-amber-400' : ''}`}
                                  />
                                </button>
                                {showDelete && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteMessage(msg, false)}
                                    title={
                                      isSudo
                                        ? 'حذف الرسالة (Soft Delete لمدة 48 ساعة)'
                                        : 'حذف الرسالة (متاح خلال ساعتين فقط)'
                                    }
                                    className="p-0.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-500 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                                {isSudo && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteMessage(msg, true)}
                                    title="مسح نهائي فوري (Sudo)"
                                    className="px-1 text-[9px] text-rose-700 dark:text-rose-300 hover:underline cursor-pointer"
                                  >
                                    فوري
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {msg.is_deleted ? (
                            <div className="max-w-[78%] px-4 py-2 rounded-2xl text-xs font-semibold italic bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043]">
                              🚫 {msg.content || 'تم حذف هذه الرسالة'}
                            </div>
                          ) : (
                            <div
                              className={`max-w-[85%] sm:max-w-[76%] px-3.5 py-2.5 rounded-2xl text-xs font-semibold leading-relaxed shadow-xs space-y-2 ${
                                isBot
                                  ? 'bg-gradient-to-l from-amber-50 dark:from-amber-950/40 to-orange-50/80 dark:to-orange-950/40 text-slate-900 dark:text-[#e3e3e3] border-2 border-amber-300/90 dark:border-amber-800/60 rounded-bl-xs'
                                  : isMe
                                  ? 'bg-indigo-600 text-white rounded-br-xs'
                                  : 'bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] rounded-bl-xs'
                              } ${msg.is_pinned ? 'ring-2 ring-amber-400/70' : ''}`}
                            >
                              {/* Forwarded / Pinned / Require Ack badges */}
                              {(msg.is_forwarded || msg.is_pinned || msg.require_ack) && (
                                <div className="flex items-center gap-1.5 flex-wrap text-[9px] font-black">
                                  {msg.is_forwarded && (
                                    <span
                                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full ${
                                        isMe
                                          ? 'bg-white/20 text-indigo-50'
                                          : 'bg-slate-100 dark:bg-[#1e1f20]/70 text-slate-500 dark:text-[#9aa0a6]'
                                      }`}
                                    >
                                      <Forward className="w-2.5 h-2.5" />
                                      <span>رسالة محوّلة</span>
                                    </span>
                                  )}
                                  {msg.is_pinned && (
                                    <span
                                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full ${
                                        isMe
                                          ? 'bg-amber-300/25 text-amber-200'
                                          : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                      }`}
                                    >
                                      <Pin className="w-2.5 h-2.5" />
                                      <span>مثبتة</span>
                                    </span>
                                  )}
                                  {msg.require_ack && (
                                    <span
                                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full ${
                                        isMe
                                          ? 'bg-emerald-300/25 text-emerald-100'
                                          : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                                      }`}
                                    >
                                      <CheckCircle2 className="w-2.5 h-2.5" />
                                      <span>تعليمات تتطلب تأكيد علم</span>
                                    </span>
                                  )}
                                </div>
                              )}

                              {/* Reply-to Quoted Preview */}
                              {msg.reply_to && (
                                <button
                                  type="button"
                                  onClick={() => scrollToMessage(msg.reply_to!.id)}
                                  className={`w-full text-start px-2.5 py-1.5 rounded-xl border-s-4 text-[11px] transition cursor-pointer ${
                                    isMe
                                      ? 'bg-white/15 hover:bg-white/25 border-amber-300 text-white'
                                      : 'bg-slate-100 dark:bg-[#1e1f20]/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border-indigo-500 text-slate-700 dark:text-[#e3e3e3]'
                                  }`}
                                >
                                  <div className="font-black text-[10px] opacity-85 truncate">
                                    ↩️ {msg.reply_to.sender_name}
                                  </div>
                                  <div className="truncate opacity-90">{msg.reply_to.preview}</div>
                                </button>
                              )}

                              {/* Model Card Bubble */}
                              {msg.message_type === 'model_card' && msg.attached_model_snapshot && (
                                <ChatModelCardBubble
                                  snapshot={msg.attached_model_snapshot}
                                  isMine={isMe}
                                  onOpenModel={handleOpenModelCard}
                                />
                              )}

                              {msg.message_type === 'image' && msg.media_url && (
                                <div className="relative group">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFullscreenImageUrl(resolveChatMediaUrl(msg.media_url))
                                    }
                                    className="block rounded-xl overflow-hidden cursor-pointer focus:outline-hidden"
                                  >
                                    <ChatAuthImage
                                      src={msg.media_url}
                                      alt="صورة مرسلة في الشات"
                                      className="max-h-64 w-auto rounded-xl object-contain bg-black/5"
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFullscreenImageUrl(resolveChatMediaUrl(msg.media_url))
                                    }
                                    title="عرض بملء الشاشة"
                                    className="absolute top-2 end-2 p-1.5 rounded-full bg-slate-900/60 text-white opacity-0 group-hover:opacity-100 transition cursor-pointer"
                                  >
                                    <Maximize2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}

                              {msg.message_type === 'voice' && msg.media_url && (
                                <VoiceMessagePlayer
                                  src={msg.media_url}
                                  durationSeconds={msg.audio_duration_seconds}
                                  isMine={isMe}
                                />
                              )}

                              {msg.content && (
                                <div className="whitespace-pre-wrap break-words">
                                  {renderTextWithMentions(
                                    msg.content,
                                    isMe,
                                    selectedConvMemberNames
                                  )}
                                </div>
                              )}

                              {/* Acknowledge Bar (تأكيد العلم والتنفيذ) */}
                              {msg.require_ack && (
                                <div
                                  className={`pt-2 mt-1 border-t flex flex-wrap items-center justify-between gap-2 ${
                                    isMe ? 'border-white/20' : 'border-slate-200 dark:border-[#3c4043]'
                                  }`}
                                >
                                  {!isMe &&
                                    (msg.has_acked ? (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60 text-[10px] font-black">
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>تم تأكيد العلم والتنفيذ</span>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleAcknowledgeMessage(msg)}
                                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black shadow-xs transition cursor-pointer"
                                      >
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>✅ تم العلم والتنفيذ</span>
                                      </button>
                                    ))}

                                  <button
                                    type="button"
                                    onClick={() => setAckDetailsMsg(msg)}
                                    title="اضغط لعرض أسماء من أكّد ومن لم يؤكد بعد"
                                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black tabular-nums transition cursor-pointer ${
                                      isMe
                                        ? 'bg-white/20 hover:bg-white/30 text-white'
                                        : 'bg-slate-100 dark:bg-[#1e1f20]/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-[#3c4043]'
                                    }`}
                                  >
                                    <span>
                                      أكّده: {toLatinDigits(msg.ack_count || 0)} /{' '}
                                      {toLatinDigits(msg.total_recipients || 0)}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Reaction Chips under the bubble */}
                          {!msg.is_deleted && reactions.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap mt-1 px-1">
                              {reactions.map((rg) => (
                                <button
                                  key={rg.emoji}
                                  type="button"
                                  onClick={() =>
                                    handleReactMessage(msg, rg.emoji as ChatReactionEmoji)
                                  }
                                  title={rg.user_names.join('، ')}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black border transition cursor-pointer tabular-nums ${
                                    rg.reacted_by_me
                                      ? 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-700 text-indigo-800 dark:text-indigo-200'
                                      : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#323438]'
                                  }`}
                                >
                                  <span>{rg.emoji}</span>
                                  <span>{toLatinDigits(rg.count)}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400">
                      <MessageSquare className="w-12 h-12 text-slate-300 dark:text-[#8e918f] mb-2 stroke-1" />
                      <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        لا توجد رسائل بعد في «{selectedConv.display_name}»
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        اكتب رسالة، الصق سكرين شوت بـ Ctrl+V، أو سجّل ريكورد صوتي بالأسفل.
                      </p>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Ready-made message templates strip */}
                {readyTemplates.length > 0 && !isRecording && !recordedBlob && (
                  <div className="px-3 py-1.5 bg-slate-50 dark:bg-[#28292c]/80 border-t border-slate-100 dark:border-[#3c4043] flex items-center gap-1.5 overflow-x-auto shrink-0">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1 shrink-0">
                      <Sparkles className="w-3 h-3 text-indigo-500" />
                      <span>قوالب جاهزة:</span>
                    </span>
                    {readyTemplates.map((tpl, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleTextChange(tpl)}
                        className="px-2.5 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-[#3c4043] text-[10px] font-semibold whitespace-nowrap transition cursor-pointer shrink-0"
                      >
                        {tpl.length > 38 ? `${tpl.slice(0, 38)}...` : tpl}
                      </button>
                    ))}
                  </div>
                )}

                {/* Reply-to Preview Bar */}
                {replyingTo && (
                  <div className="px-3.5 py-2 bg-slate-100 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0 border-s-4 border-indigo-600 ps-2.5">
                      <Reply className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] font-black text-indigo-800 dark:text-indigo-300 truncate">
                          الرد على {replyingTo.sender_name}
                        </p>
                        <p className="text-xs font-semibold text-slate-600 dark:text-[#c4c7c5] truncate">
                          {replyingTo.message_type === 'model_card'
                            ? `🏷️ موديل ${toLatinDigits(replyingTo.attached_model_snapshot?.model_code || '')}`
                            : replyingTo.content ||
                              (replyingTo.message_type === 'image' ? '🖼️ صورة' : '🎤 رسالة صوتية')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="p-1 rounded-full hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] cursor-pointer shrink-0"
                      title="إلغاء الرد"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Staged Model Card Preview Bar */}
                {pendingModel && (
                  <div className="px-3.5 py-2 bg-violet-50/80 dark:bg-violet-950/40 border-t border-violet-200 dark:border-violet-800/60 flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-11 h-11 rounded-xl overflow-hidden bg-white dark:bg-[#1e1f20] border border-violet-200 dark:border-violet-800/60 shrink-0 flex items-center justify-center">
                        {pendingModel.image ? (
                          <img
                            src={resolveChatMediaUrl(pendingModel.image)}
                            alt={pendingModel.model_code}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Tag className="w-5 h-5 text-violet-500" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-black text-violet-950 dark:text-violet-200 truncate tabular-nums">
                          🏷️ كارت موديل: {toLatinDigits(pendingModel.model_code)}
                        </p>
                        <p className="text-[10px] font-bold text-violet-700 dark:text-violet-300 truncate">
                          {pendingModel.factory_name ? `🏭 ${pendingModel.factory_name} • ` : ''}
                          {pendingModel.status}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingModel(null)}
                      className="p-1.5 rounded-full bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 cursor-pointer shrink-0"
                      title="إلغاء كارت الموديل"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Staged Image Preview Bar (from picker or Ctrl+V paste) */}
                {(pendingImagePreview || isCompressingImage) && (
                  <div className="px-3.5 py-2 bg-indigo-50/70 dark:bg-indigo-950/40 border-t border-indigo-200 dark:border-indigo-800/60 flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {pendingImagePreview ? (
                        <img
                          src={pendingImagePreview}
                          alt="معاينة الصورة"
                          className="w-12 h-12 rounded-xl object-cover border border-indigo-200 dark:border-indigo-800/60 shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-indigo-100 dark:bg-indigo-950/50 animate-pulse shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-black text-indigo-900 dark:text-indigo-200 truncate">
                          {isCompressingImage ? 'جاري ضغط الصورة تلقائياً...' : 'صورة جاهزة للإرسال'}
                        </p>
                        {pendingImageFile && (
                          <p className="text-[10px] text-indigo-700 dark:text-indigo-300 tabular-nums">
                            الحجم بعد الضغط: {toLatinDigits(Math.max(1, Math.round(pendingImageFile.size / 1024)))} KB
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={clearPendingImage}
                      className="p-1.5 rounded-full bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 cursor-pointer"
                      title="إلغاء الصورة"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Bottom Composer Bar */}
                <div className="relative p-3 border-t border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shrink-0 space-y-2">
                  {/* @Mention Autocomplete Popup */}
                  {mentionQuery !== null && mentionCandidates.length > 0 && !isRecording && (
                    <div className="absolute bottom-full start-3 end-3 mb-1.5 z-40 bg-white dark:bg-[#28292c] rounded-2xl border border-indigo-200 dark:border-[#3c4043] shadow-xl max-h-48 overflow-y-auto p-1.5 space-y-0.5">
                      <div className="px-2.5 py-1 text-[10px] font-black text-indigo-600 dark:text-indigo-400 border-b border-slate-100 dark:border-[#3c4043]">
                        منشن عضو في المحادثة (@)
                      </div>
                      {mentionCandidates.map((cand) => (
                        <button
                          key={cand.key}
                          type="button"
                          onClick={() => handleInsertMention(cand.label, cand.key)}
                          className="w-full text-start px-2.5 py-1.5 rounded-xl hover:bg-indigo-50 dark:hover:bg-[#323438]/80 flex items-center justify-between gap-2 transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {cand.key === 'ALL' ? (
                              <span className="w-6 h-6 rounded-lg bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 flex items-center justify-center font-black text-xs shrink-0">
                                @
                              </span>
                            ) : (
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  cand.isOnline ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-[#3c4043]'
                                }`}
                              />
                            )}
                            <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                              @{cand.label}
                            </span>
                          </div>
                          <span className="text-[10px] font-semibold text-slate-400 truncate">
                            {cand.subtitle}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {isRecording ? (
                    /* Active Voice Recording UI (Live Timer + Auto-stop at 02:00) */
                    <div className="flex items-center justify-between gap-2 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-2xl px-3.5 py-2">
                      <div className="flex items-center gap-2.5">
                        <span className="w-3 h-3 rounded-full bg-rose-600 animate-ping" />
                        <span className="text-xs font-black text-rose-800 dark:text-rose-300">
                          🎤 جاري التسجيل...
                        </span>
                        <span className="text-xs font-black text-rose-900 dark:text-rose-200 tabular-nums bg-white dark:bg-[#1e1f20] px-2 py-0.5 rounded-lg border border-rose-200 dark:border-rose-800/60">
                          {formatDurationMMSS(recordingSeconds)} / 02:00
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={cancelVoiceRecording}
                          className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold cursor-pointer"
                        >
                          إلغاء
                        </button>
                        <button
                          type="button"
                          onClick={stopVoiceRecording}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          <span>إيقاف ومعاينة</span>
                        </button>
                      </div>
                    </div>
                  ) : recordedBlob && recordedPreviewUrl ? (
                    /* Recorded Voice Preview -> Cancel or Send */
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 rounded-2xl px-3.5 py-2">
                      <VoiceMessagePlayer
                        src={recordedPreviewUrl}
                        durationSeconds={recordedDuration}
                        isMine={false}
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={cancelVoiceRecording}
                          disabled={isSending}
                          className="px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-bold cursor-pointer"
                        >
                          إلغاء
                        </button>
                        <button
                          type="button"
                          onClick={sendRecordedVoice}
                          disabled={isSending}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5 rtl:-scale-x-100" />
                          <span>{isSending ? 'جاري الرفع...' : 'إرسال الريكورد'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    /* Standard Text + Image + Voice + Model Card + Require Ack */
                    <>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setRequireAck((v) => !v)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black border transition cursor-pointer ${
                            requireAck
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                              : 'bg-slate-50 dark:bg-[#28292c]/80 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-slate-600 dark:text-[#c4c7c5] hover:text-emerald-700 dark:hover:text-emerald-300 border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>☑️ يتطلب تأكيد علم</span>
                        </button>

                        {selectedConv.conversation_type === 'group' && (
                          <button
                            type="button"
                            onClick={() => {
                              const sep =
                                messageText && !messageText.endsWith(' ') ? ' ' : '';
                              handleTextChange(`${messageText}${sep}@`);
                            }}
                            className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer"
                          >
                            اكتب @ لمنشن عضو أو @الكل
                          </button>
                        )}
                      </div>

                      <form onSubmit={handleSend} className="flex items-center gap-1.5 sm:gap-2">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handleFileInputChange}
                          className="hidden"
                        />

                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          title="إرسال صورة (أو الصق سكرين شوت بـ Ctrl+V)"
                          className="inline-flex items-center gap-1 px-2.5 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer shrink-0"
                        >
                          <ImageIcon className="w-4 h-4" />
                          <span className="hidden lg:inline">صورة</span>
                        </button>

                        <button
                          type="button"
                          onClick={startVoiceRecording}
                          title="تسجيل ريكورد صوتي (بحد أقصى دقيقتين 02:00)"
                          className="inline-flex items-center gap-1 px-2.5 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-700 dark:text-[#e3e3e3] hover:text-rose-700 dark:hover:text-rose-300 border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer shrink-0"
                        >
                          <Mic className="w-4 h-4" />
                          <span className="hidden lg:inline">ريكورد</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowModelPicker(true)}
                          title="إرفاق كارت موديل في المحادثة"
                          className="inline-flex items-center gap-1 px-2.5 py-2.5 rounded-full bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-600 text-violet-800 dark:text-violet-300 hover:text-white border border-violet-200 dark:border-violet-800/60 text-xs font-black transition cursor-pointer shrink-0"
                        >
                          <Tag className="w-4 h-4" />
                          <span className="hidden sm:inline">🏷️ موديل</span>
                        </button>

                        <input
                          type="text"
                          placeholder={
                            pendingModel
                              ? `أضف ملاحظة اختيارية على موديل ${toLatinDigits(pendingModel.model_code)} ثم اضغط إرسال...`
                              : pendingImageFile
                                ? 'أضف تعليقاً اختيارياً للصورة ثم اضغط إرسال...'
                                : 'اكتب رسالتك، استخدم @ للمنشن، أو الصق صورة بـ Ctrl+V...'
                          }
                          value={messageText}
                          onChange={(e) => handleTextChange(e.target.value)}
                          onPaste={handlePaste}
                          onBlur={() => sendTypingHeartbeat('', true)}
                          className="flex-1 min-w-0 px-3.5 sm:px-4 py-2.5 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-full text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:bg-white dark:focus:bg-[#28292c] transition text-slate-900 dark:text-[#e3e3e3]"
                        />

                        <button
                          type="submit"
                          disabled={
                            isSending ||
                            isCompressingImage ||
                            (!messageText.trim() && !pendingImageFile && !pendingModel)
                          }
                          className="px-4 sm:px-5 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Send className="w-3.5 h-3.5 rtl:-scale-x-100" />
                          <span>{isSending ? '...' : 'إرسال'}</span>
                        </button>
                      </form>
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-slate-400">
                <MessageSquare className="w-14 h-14 text-slate-200 dark:text-[#8e918f] mb-3 stroke-1" />
                <p className="text-sm font-black text-slate-600 dark:text-[#c4c7c5]">اختر محادثة أو ابدأ جروباً جديداً</p>
                <p className="text-xs text-slate-400 mt-1 max-w-sm">
                  يمكنك مراسلة أي موظف أو إنشاء جروب لقسمك، إرسال صور بـ Ctrl+V، تسجيل ريكوردات حتى دقيقتين، أو إرسال رنة فورية.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* New Group Modal */}
      {showNewGroupModal && (
        <div
          className="fixed inset-0 z-[140] bg-slate-950/60 dark:bg-black/75 flex items-center justify-center p-4"
          onClick={() => setShowNewGroupModal(false)}
        >
          <form
            onSubmit={handleCreateGroup}
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between bg-slate-50 dark:bg-[#28292c]/80">
              <h4 className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>إنشاء جروب جديد</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowNewGroupModal(false)}
                className="p-1 rounded-full hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  اسم الجروب
                </label>
                <input
                  type="text"
                  required
                  value={newGroupTitle}
                  onChange={(e) => setNewGroupTitle(e.target.value)}
                  placeholder="مثال: جروب القص والفرز"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
                  اختر أعضاء الجروب ({toLatinDigits(newGroupMembers.length)} محدد)
                </label>
                <input
                  type="text"
                  value={groupMemberSearch}
                  onChange={(e) => setGroupMemberSearch(e.target.value)}
                  placeholder="بحث عن عضو..."
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] text-xs font-semibold focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                />
                <div className="max-h-52 overflow-y-auto space-y-1 border border-slate-200 dark:border-[#3c4043] rounded-2xl p-2 bg-slate-50/50 dark:bg-[#28292c]">
                  {contacts
                    .filter(
                      (c) =>
                        !groupMemberSearch.trim() ||
                        c.real_name.toLowerCase().includes(groupMemberSearch.toLowerCase()) ||
                        c.username.toLowerCase().includes(groupMemberSearch.toLowerCase())
                    )
                    .map((c) => {
                      const checked = newGroupMembers.includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            setNewGroupMembers((prev) =>
                              checked ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                            )
                          }
                          className={`w-full flex items-center justify-between p-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                            checked
                              ? 'bg-indigo-600 text-white'
                              : 'bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <UserAvatar
                              src={c.avatar}
                              name={c.real_name}
                              username={c.username}
                              sizeClass="w-6 h-6 text-[10px]"
                              fallbackClassName={
                                checked
                                  ? 'bg-white/20 text-white font-black'
                                  : 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-black'
                              }
                            />
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                onlineUserKeys.has(c.user_key) ? 'bg-emerald-400' : 'bg-slate-300 dark:bg-[#3c4043]'
                              }`}
                            />
                            <span className="truncate">{c.real_name}</span>
                            <span
                              className={`text-[10px] truncate ${
                                checked ? 'text-indigo-200' : 'text-slate-400'
                              }`}
                            >
                              ({c.role})
                            </span>
                          </div>
                          {checked && <Check className="w-4 h-4 shrink-0" />}
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewGroupModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={creatingGroup || !newGroupTitle.trim()}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
              >
                {creatingGroup ? 'جاري الإنشاء...' : 'إنشاء الجروب'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Phase 2 Modals: Model Picker, Forward, Ack Details, Quick Model Preview */}
      {showModelPicker && (
        <ChatModelPickerModal
          models={models || []}
          onSelect={(model) => {
            clearPendingImage();
            setPendingModel(model);
            setShowModelPicker(false);
          }}
          onClose={() => setShowModelPicker(false)}
        />
      )}

      {forwardingMsg && (
        <ChatForwardModal
          message={forwardingMsg}
          conversations={conversations}
          submitting={isForwarding}
          onConfirm={handleForwardConfirm}
          onClose={() => setForwardingMsg(null)}
        />
      )}

      {ackDetailsMsg && (
        <ChatAckDetailsModal message={ackDetailsMsg} onClose={() => setAckDetailsMsg(null)} />
      )}

      {quickPreviewModel && (
        <ChatModelQuickPreviewModal
          snapshot={quickPreviewModel}
          onClose={() => setQuickPreviewModel(null)}
        />
      )}

      {/* Fullscreen Image Lightbox */}
      {fullscreenImageUrl && (
        <div
          className="fixed inset-0 z-[200] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setFullscreenImageUrl(null)}
        >
          <button
            type="button"
            onClick={() => setFullscreenImageUrl(null)}
            aria-label="إغلاق عرض الصورة"
            className="absolute top-4 end-4 p-2.5 rounded-full bg-white/15 hover:bg-white/30 text-white transition cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
          <ChatAuthImage
            src={fullscreenImageUrl}
            alt="عرض الصورة بملء الشاشة"
            onClick={(e) => e.stopPropagation()}
            className="max-w-[95vw] max-h-[92vh] rounded-2xl object-contain shadow-2xl"
            loading="eager"
          />
        </div>
      )}
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
