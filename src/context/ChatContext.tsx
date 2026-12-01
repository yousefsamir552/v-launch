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
import type { ChatIncomingRing, ChatPulseResponse, ChatTypingEntry } from '../types';
import {
  playMessageNotificationSound,
  showDesktopMessageNotification,
  startIncomingRingtone,
  stopIncomingRingtone,
  unlockChatAudio
} from '../utils/chatSounds';

interface ChatContextValue {
  totalUnreadCount: number;
  perConversationUnread: Record<string, number>;
  latestMessageId: number | null;
  onlineUserKeys: Set<string>;
  lastSeenMap: Record<string, string>;
  typingMap: Record<string, ChatTypingEntry[]>;
  incomingRings: ChatIncomingRing[];
  activeRing: ChatIncomingRing | null;
  isChatModalOpen: boolean;
  targetConversationId: number | null;
  openChatModal: (conversationId?: number | null) => void;
  closeChatModal: () => void;
  clearTargetConversationId: () => void;
  dismissRing: (ringId: number) => Promise<void>;
  refreshPulse: () => Promise<void>;
}

const ChatContext = createContext<ChatContextValue | null>(null);

const PULSE_INTERVAL_MS = 4500;

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser } = useApp();

  const [totalUnreadCount, setTotalUnreadCount] = useState<number>(0);
  const [perConversationUnread, setPerConversationUnread] = useState<Record<string, number>>({});
  const [latestMessageId, setLatestMessageId] = useState<number | null>(null);
  const [onlineUserKeysList, setOnlineUserKeysList] = useState<string[]>([]);
  const [lastSeenMap, setLastSeenMap] = useState<Record<string, string>>({});
  const [typingMap, setTypingMap] = useState<Record<string, ChatTypingEntry[]>>({});
  const [incomingRings, setIncomingRings] = useState<ChatIncomingRing[]>([]);
  const [isChatModalOpen, setIsChatModalOpen] = useState<boolean>(false);
  const [targetConversationId, setTargetConversationId] = useState<number | null>(null);

  const dismissedRingIdsRef = useRef<Set<number>>(new Set());
  const lastNotifiedMessageIdRef = useRef<number | null>(null);
  const initializedPulseRef = useRef<boolean>(false);
  const currentUserIdRef = useRef<string>('');
  currentUserIdRef.current = currentUser?.id || '';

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
      setPerConversationUnread(data.per_conversation_unread || {});
      setOnlineUserKeysList(Array.isArray(data.online_user_keys) ? data.online_user_keys : []);
      setLastSeenMap(data.last_seen_map || {});
      setTypingMap(data.typing_map || {});

      const freshRings = (data.incoming_rings || []).filter(
        (r) => !dismissedRingIdsRef.current.has(r.id)
      );
      setIncomingRings(freshRings);

      const newLatestId = data.latest_message_id ?? null;
      setLatestMessageId(newLatestId);

      // Alert sound + Desktop Notification only AFTER initial baseline pulse
      if (!initializedPulseRef.current) {
        initializedPulseRef.current = true;
        lastNotifiedMessageIdRef.current = newLatestId;
        return;
      }

      if (
        newLatestId != null &&
        (lastNotifiedMessageIdRef.current == null || newLatestId > lastNotifiedMessageIdRef.current)
      ) {
        lastNotifiedMessageIdRef.current = newLatestId;
        const latest = data.latest_message;
        const isFromOther =
          latest && latest.sender_key && latest.sender_key !== currentUserIdRef.current;

        if (isFromOther) {
          playMessageNotificationSound();
          if (typeof document !== 'undefined' && document.hidden) {
            showDesktopMessageNotification(
              `💬 رسالة جديدة من ${latest.sender_name || 'زميلك'}`,
              latest.preview || 'لديك رسالة جديدة في الشات الداخلي',
              () => {
                openChatModal(latest.conversation_id);
              }
            );
          }
        }
      }
    },
    [openChatModal]
  );

  const refreshPulse = useCallback(async () => {
    if (!currentUserIdRef.current) return;
    try {
      const data = await api.getChatPulse();
      applyPulse(data);
    } catch {
      // Transient network errors should not disrupt the app
    }
  }, [applyPulse]);

  // Reset state on logout / user switch, and start lightweight 4.5s pulse when logged in
  useEffect(() => {
    if (!currentUser?.id) {
      initializedPulseRef.current = false;
      lastNotifiedMessageIdRef.current = null;
      dismissedRingIdsRef.current.clear();
      setTotalUnreadCount(0);
      setPerConversationUnread({});
      setLatestMessageId(null);
      setOnlineUserKeysList([]);
      setLastSeenMap({});
      setTypingMap({});
      setIncomingRings([]);
      setIsChatModalOpen(false);
      setTargetConversationId(null);
      stopIncomingRingtone();
      return;
    }

    initializedPulseRef.current = false;
    lastNotifiedMessageIdRef.current = null;
    refreshPulse();

    const timer = window.setInterval(() => {
      refreshPulse();
    }, PULSE_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      stopIncomingRingtone();
    };
  }, [currentUser?.id, refreshPulse]);

  // Play repeating Web Audio phone ringtone while there is an active incoming ring
  const activeRing = incomingRings.length > 0 ? incomingRings[0] : null;
  useEffect(() => {
    if (activeRing) {
      startIncomingRingtone();
    } else {
      stopIncomingRingtone();
    }
    return () => {
      if (!activeRing) {
        stopIncomingRingtone();
      }
    };
  }, [activeRing]);

  const dismissRing = useCallback(async (ringId: number) => {
    dismissedRingIdsRef.current.add(ringId);
    stopIncomingRingtone();
    setIncomingRings((prev) => prev.filter((r) => r.id !== ringId));
    try {
      await api.dismissChatRing(ringId);
    } catch {
      // Already dismissed/expired on server
    }
  }, []);

  const onlineUserKeys = useMemo(() => new Set(onlineUserKeysList), [onlineUserKeysList]);

  const value = useMemo<ChatContextValue>(
    () => ({
      totalUnreadCount,
      perConversationUnread,
      latestMessageId,
      onlineUserKeys,
      lastSeenMap,
      typingMap,
      incomingRings,
      activeRing,
      isChatModalOpen,
      targetConversationId,
      openChatModal,
      closeChatModal,
      clearTargetConversationId,
      dismissRing,
      refreshPulse
    }),
    [
      totalUnreadCount,
      perConversationUnread,
      latestMessageId,
      onlineUserKeys,
      lastSeenMap,
      typingMap,
      incomingRings,
      activeRing,
      isChatModalOpen,
      targetConversationId,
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
