import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { api } from '../api/client';
import { useApp } from './AppContext';
import { useNotificationCenter } from './NotificationCenterContext';
import type { ChatIncomingRing, ChatPulseResponse, ChatTypingEntry } from '../types';
import { createGuardedRunner, startAdaptivePoll, type GuardedRunner } from '../utils/pollingGuard';
import {
  playMessageNotificationSound,
  showDesktopMessageNotification,
  startIncomingRingtone,
  stopIncomingRingtone,
  unlockChatAudio
} from '../utils/chatSounds';

interface ChatContextValue {
  totalUnreadCount: number;
  unreadMentionsCount: number;
  perConversationUnread: Record<string, number>;
  perConversationMentions: Record<string, number>;
  mutedConversationIds: Set<number>;
  latestMessageId: number | null;
  onlineUserKeys: Set<string>;
  lastSeenMap: Record<string, string>;
  typingMap: Record<string, ChatTypingEntry[]>;
  incomingRings: ChatIncomingRing[];
  activeRing: ChatIncomingRing | null;
  isChatModalOpen: boolean;
  targetConversationId: number | null;
  activeConversationId: number | null;
  setActiveConversationId: (conversationId: number | null) => void;
  openChatModal: (conversationId?: number | null) => void;
  closeChatModal: () => void;
  clearTargetConversationId: () => void;
  dismissRing: (ringId: number) => Promise<void>;
  refreshPulse: () => Promise<void>;
}

const ChatContext = createContext<ChatContextValue | null>(null);

// Smart adaptive polling: 60s when tab is active, slowed to 120s in background tabs
// so chat message & ringtone alerts still fire without stressing the server.
const PULSE_ACTIVE_INTERVAL_MS = 60_000;
const PULSE_BACKGROUND_INTERVAL_MS = 120_000;
const PULSE_VISIBILITY_COOLDOWN_MS = 10_000;

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser } = useApp();
  const { pushInAppToast, dismissToast } = useNotificationCenter();

  const [totalUnreadCount, setTotalUnreadCount] = useState<number>(0);
  const [unreadMentionsCount, setUnreadMentionsCount] = useState<number>(0);
  const [perConversationUnread, setPerConversationUnread] = useState<Record<string, number>>({});
  const [perConversationMentions, setPerConversationMentions] = useState<Record<string, number>>(
    {}
  );
  const [mutedConvIdsList, setMutedConvIdsList] = useState<number[]>([]);
  const [latestMessageId, setLatestMessageId] = useState<number | null>(null);
  const [onlineUserKeysList, setOnlineUserKeysList] = useState<string[]>([]);
  const [lastSeenMap, setLastSeenMap] = useState<Record<string, string>>({});
  const [typingMap, setTypingMap] = useState<Record<string, ChatTypingEntry[]>>({});
  const [incomingRings, setIncomingRings] = useState<ChatIncomingRing[]>([]);
  const [isChatModalOpen, setIsChatModalOpen] = useState<boolean>(false);
  const [targetConversationId, setTargetConversationId] = useState<number | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);

  const dismissedRingIdsRef = useRef<Set<number>>(new Set());
  const notifiedRingIdsRef = useRef<Set<number>>(new Set());
  const lastAlertedMessageIdRef = useRef<number | null>(null);
  const initializedPulseRef = useRef<boolean>(false);
  const currentUserIdRef = useRef<string>('');
  currentUserIdRef.current = currentUser?.id || '';
  const isChatModalOpenRef = useRef<boolean>(isChatModalOpen);
  isChatModalOpenRef.current = isChatModalOpen;
  const activeConversationIdRef = useRef<number | null>(activeConversationId);
  activeConversationIdRef.current = activeConversationId;

  // Unlock Web Audio API on the user's first pointer/key interaction
  useEffect(() => {
    const unlock = () => unlockChatAudio();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const openChatModal = useCallback((conversationId?: number | null) => {
    if (conversationId != null) {
      setTargetConversationId(conversationId);
    }
    setIsChatModalOpen(true);
  }, []);

  const closeChatModal = useCallback(() => {
    setIsChatModalOpen(false);
  }, []);

  const clearTargetConversationId = useCallback(() => {
    setTargetConversationId(null);
  }, []);

  const applyPulse = useCallback(
    (data: ChatPulseResponse) => {
      setTotalUnreadCount(Number(data.total_unread_count || 0));
      setUnreadMentionsCount(Number(data.unread_mentions_count || 0));
      setPerConversationUnread(data.per_conversation_unread || {});
      setPerConversationMentions(data.per_conversation_mentions || {});
      setMutedConvIdsList(
        Array.isArray(data.muted_conversation_ids) ? data.muted_conversation_ids : []
      );
      setOnlineUserKeysList(Array.isArray(data.online_user_keys) ? data.online_user_keys : []);
      setLastSeenMap(data.last_seen_map || {});
      setTypingMap(data.typing_map || {});

      const freshRings = (data.incoming_rings || []).filter(
        (r) => !dismissedRingIdsRef.current.has(r.id)
      );
      setIncomingRings(freshRings);

      const newLatestId = data.latest_message_id ?? null;
      setLatestMessageId(newLatestId);

      // Alertable message respects Mute (unmuted conversation OR @mention breaks mute)
      const alertableMsg =
        data.latest_alertable_message ??
        (data.latest_message && data.latest_message.should_play_sound !== false
          ? data.latest_message
          : null);
      const alertableId = data.latest_alertable_message_id ?? alertableMsg?.id ?? null;

      // Alert sound + Desktop Notification only AFTER initial baseline pulse
      if (!initializedPulseRef.current) {
        initializedPulseRef.current = true;
        lastAlertedMessageIdRef.current = alertableId;
        return;
      }

      if (
        alertableId != null &&
        alertableMsg &&
        (lastAlertedMessageIdRef.current == null || alertableId > lastAlertedMessageIdRef.current)
      ) {
        lastAlertedMessageIdRef.current = alertableId;
        const isFromOther =
          alertableMsg.sender_key && alertableMsg.sender_key !== currentUserIdRef.current;

        if (isFromOther) {
          const isViewingSameRoom =
            isChatModalOpenRef.current &&
            activeConversationIdRef.current != null &&
            activeConversationIdRef.current === alertableMsg.conversation_id &&
            !(typeof document !== 'undefined' && document.hidden);

          playMessageNotificationSound();

          const title = alertableMsg.mentions_me
            ? `🔔 منشن من ${alertableMsg.sender_name || 'زميلك'}`
            : `💬 رسالة جديدة من ${alertableMsg.sender_name || 'زميلك'}`;
          const body = alertableMsg.preview || 'لديك رسالة جديدة في الشات الداخلي';
          const msgTag = `chat-msg-${alertableMsg.id}`;

          if (!isViewingSameRoom) {
            pushInAppToast({
              id: msgTag,
              tag: msgTag,
              category: 'chat',
              title,
              body,
              conversationId: alertableMsg.conversation_id
            });
          }

          if (typeof document !== 'undefined' && document.hidden) {
            showDesktopMessageNotification(
              title,
              body,
              () => {
                openChatModal(alertableMsg.conversation_id);
              },
              { tag: msgTag }
            );
          }
        }
      }
    },
    [openChatModal, pushInAppToast]
  );

  const applyPulseRef = useRef(applyPulse);
  applyPulseRef.current = applyPulse;

  const pulseRunnerRef = useRef<GuardedRunner | null>(null);
  if (!pulseRunnerRef.current) {
    pulseRunnerRef.current = createGuardedRunner({
      minCooldownMs: PULSE_VISIBILITY_COOLDOWN_MS,
      task: async () => {
        if (!currentUserIdRef.current) return;
        try {
          const data = await api.getChatPulse();
          applyPulseRef.current(data);
        } catch {
          // Transient network errors should not disrupt the app
        }
      }
    });
  }

  const refreshPulse = useCallback(async () => {
    if (!currentUserIdRef.current) return;
    await pulseRunnerRef.current!.run({ force: true });
  }, []);

  const currentUserId = currentUser?.id ?? null;

  // Reset state on logout / user switch & start visibility-aware smart polling (60s active / 120s background).
  useEffect(() => {
    pulseRunnerRef.current?.reset();
    if (!currentUserId) {
      initializedPulseRef.current = false;
      lastAlertedMessageIdRef.current = null;
      dismissedRingIdsRef.current.clear();
      notifiedRingIdsRef.current.clear();
      setTotalUnreadCount(0);
      setUnreadMentionsCount(0);
      setPerConversationUnread({});
      setPerConversationMentions({});
      setMutedConvIdsList([]);
      setLatestMessageId(null);
      setOnlineUserKeysList([]);
      setLastSeenMap({});
      setTypingMap({});
      setIncomingRings([]);
      setIsChatModalOpen(false);
      setTargetConversationId(null);
      setActiveConversationId(null);
      stopIncomingRingtone();
      return;
    }

    initializedPulseRef.current = false;
    lastAlertedMessageIdRef.current = null;

    const stopPolling = startAdaptivePoll({
      activeIntervalMs: PULSE_ACTIVE_INTERVAL_MS,
      backgroundIntervalMs: PULSE_BACKGROUND_INTERVAL_MS,
      pauseWhenHidden: false,
      visibilityCooldownMs: PULSE_VISIBILITY_COOLDOWN_MS,
      runImmediately: true,
      runner: pulseRunnerRef.current!
    });

    return () => {
      stopPolling();
      stopIncomingRingtone();
    };
  }, [currentUserId]);

  // Play repeating Web Audio phone ringtone + visual/desktop alert while there is an active incoming ring
  const activeRing = incomingRings.length > 0 ? incomingRings[0] : null;
  useEffect(() => {
    if (activeRing) {
      startIncomingRingtone();
      if (!notifiedRingIdsRef.current.has(activeRing.id)) {
        notifiedRingIdsRef.current.add(activeRing.id);
        const ringTag = `chat-ring-${activeRing.id}`;
        const ringTitle = `🔔 ${activeRing.sender_name || 'زميلك'} بيرن عليك!`;
        const ringBody = 'يطلب انتباهك الفوري في المراسلات الداخلية للمصنع';
        pushInAppToast({
          id: ringTag,
          tag: ringTag,
          category: 'buzz',
          title: ringTitle,
          body: ringBody,
          sticky: true,
          conversationId: activeRing.conversation_id
        });
        if (typeof document !== 'undefined' && document.hidden) {
          showDesktopMessageNotification(
            ringTitle,
            ringBody,
            () => openChatModal(activeRing.conversation_id),
            { tag: ringTag, requireInteraction: true }
          );
        }
      }
    } else {
      stopIncomingRingtone();
    }
    return () => {
      if (!activeRing) {
        stopIncomingRingtone();
      }
    };
  }, [activeRing, openChatModal, pushInAppToast]);

  const dismissRing = useCallback(async (ringId: number) => {
    dismissedRingIdsRef.current.add(ringId);
    stopIncomingRingtone();
    dismissToast(`chat-ring-${ringId}`);
    setIncomingRings((prev) => prev.filter((r) => r.id !== ringId));
    try {
      await api.dismissChatRing(ringId);
    } catch {
      // Already dismissed/expired on server
    }
  }, [dismissToast]);

  const onlineUserKeys = useMemo(() => new Set(onlineUserKeysList), [onlineUserKeysList]);
  const mutedConversationIds = useMemo(() => new Set(mutedConvIdsList), [mutedConvIdsList]);

  const value = useMemo<ChatContextValue>(
    () => ({
      totalUnreadCount,
      unreadMentionsCount,
      perConversationUnread,
      perConversationMentions,
      mutedConversationIds,
      latestMessageId,
      onlineUserKeys,
      lastSeenMap,
      typingMap,
      incomingRings,
      activeRing,
      isChatModalOpen,
      targetConversationId,
      activeConversationId,
      setActiveConversationId,
      openChatModal,
      closeChatModal,
      clearTargetConversationId,
      dismissRing,
      refreshPulse
    }),
    [
      totalUnreadCount,
      unreadMentionsCount,
      perConversationUnread,
      perConversationMentions,
      mutedConversationIds,
      latestMessageId,
      onlineUserKeys,
      lastSeenMap,
      typingMap,
      incomingRings,
      activeRing,
      isChatModalOpen,
      targetConversationId,
      activeConversationId,
      openChatModal,
      closeChatModal,
      clearTargetConversationId,
      dismissRing,
      refreshPulse
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
};

export const useChat = (): ChatContextValue => {
  const ctx = useContext(ChatContext);
  if (!ctx) {
    throw new Error('useChat must be used within a ChatProvider');
  }
  return ctx;
};
