/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { storage } from '../services/storage';
import notificationService from '../services/notificationService';
import { useToast } from '../components/ui/Toast';
import { AuthContext } from './AuthContext';
import { getRefreshedToken } from '../services/api';

export const NotificationContext = createContext(null);

export const NotificationProvider = ({ children }) => {
  const { user, loading } = useContext(AuthContext);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [socket, setSocket] = useState(null);
  const queryClient = useQueryClient();
  const toast = useToast();

  const currentUserId = user?._id || user?.userId || user?.id;

  // ── 1. Unread Count Query ──
  const { data: unreadCount = 0 } = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: notificationService.getUnreadCount,
    enabled: Boolean(currentUserId && !loading),
    staleTime: 1000 * 60 * 2, // 2 minutes (updated via real-time socket)
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    retry: 1, // Allow 1 retry after interceptor refresh
  });

  // ── 2. Active Platform Announcements Query ──
  const { data: announcements = [] } = useQuery({
    queryKey: ['announcements', 'active'],
    queryFn: notificationService.getActiveAnnouncements,
    enabled: Boolean(currentUserId && !loading),
    staleTime: 1000 * 60 * 5, // 5 minutes
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  // ── 3. Real-time WebSocket Connection ──
  useEffect(() => {
    if (!currentUserId) return;

    let active = true;
    let newSocket = null;

    const connectNotifications = async () => {
      const token = await storage.getAccessToken();
      if (!token || !active) return;

      const baseURL = import.meta.env.VITE_API_BASE_URL
        ? import.meta.env.VITE_API_BASE_URL.replace(/\/api\/?$/, '')
        : typeof window !== 'undefined' && window.location.origin
          ? window.location.origin
          : 'https://zeitnahacademy.com';

      newSocket = io(`${baseURL}/notifications`, {
        path: '/api/socket.io/',
        // Dynamic auth callback ensures every handshake and reconnect uses the latest token
        auth: (cb) => {
          cb({ token: storage.getAccessToken() });
        },
        transports: ['polling', 'websocket'],
        autoConnect: true,
        reconnection: true,
        reconnectionAttempts: 8,
        reconnectionDelay: 2000,
        reconnectionDelayMax: 10000,
        timeout: 10000,
      });

      if (!active) {
        newSocket.disconnect();
        return;
      }

      setSocket(newSocket);

      // Handle upgrade probe errors gracefully without disconnecting active polling session
      newSocket.io.engine.on('upgradeError', (err) => {
        if (import.meta.env.DEV) {
          console.debug('[Socket:notifications] Upgrade probe error (polling remains healthy):', err?.message);
        }
      });

      newSocket.on('connect', () => {
        // Connected to /notifications socket
      });

      newSocket.on('disconnect', (reason) => {
        if (import.meta.env.DEV) {
          console.debug('[Socket:notifications] Disconnected, reason:', reason);
        }
      });

      newSocket.on('reconnect_failed', () => {
        console.warn('[Socket:notifications] Reconnection failed after maximum attempts');
      });

      newSocket.on('notification', (newNotif) => {
        if (!newNotif) return;

        // Optimistically increment unread count
        queryClient.setQueryData(['notifications', 'unread-count'], (old = 0) => Math.max(0, Number(old) + 1));

        // Invalidate queries so lists update in background with server state
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
        queryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] });

        // Gentle toast notification
        if (newNotif?.title) {
          toast.info(newNotif.title, newNotif.message || 'You have a new update');
        }
      });

      newSocket.on('announcement', () => {
        queryClient.invalidateQueries({ queryKey: ['announcements', 'active'] });
        queryClient.invalidateQueries({ queryKey: ['platform-announcements'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
        queryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] });
      });

      newSocket.on('notificationRead', () => {
        queryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
      });

      let lastLogTime = 0;
      newSocket.on('connect_error', async (err) => {
        // If user is already logged out or token is gone, disconnect immediately without noise
        if (!storage.getAccessToken() || !active) {
          if (newSocket) newSocket.disconnect();
          return;
        }

        // Check if error is an auth failure (including expired JWT or Engine.IO disconnect)
        const isTokenExpired = Boolean(storage.isAccessTokenExpired && storage.isAccessTokenExpired(15));
        const isAuthError =
          isTokenExpired ||
          err.message?.includes('jwt') ||
          err.message?.includes('unauthorized') ||
          err.message?.includes('Unauthorized') ||
          err.message?.includes('authentication') ||
          (err.message === 'xhr poll error' && (err.description === 401 || (err.context && err.context.status === 401)));

        if (isAuthError && active) {
          try {
            const freshToken = await getRefreshedToken();
            if (freshToken && active && newSocket) {
              newSocket.auth = { token: freshToken };
              newSocket.connect();
            } else if (newSocket) {
              newSocket.disconnect();
            }
          } catch {
            // Token refresh failed permanently; halt reconnection attempts
            if (newSocket) {
              newSocket.disconnect();
            }
          }
          return;
        }

        const now = Date.now();
        if (now - lastLogTime > 15000) {
          lastLogTime = now;
          const transport = newSocket?.io?.engine?.transport?.name || 'unknown';
          const readyState = newSocket?.io?.engine?.readyState || 'unknown';
          console.warn(`[Socket:notifications] Connection note (${transport}, readyState: ${readyState}):`, err.message);
        }
      });
    };

    connectNotifications();

    // Cross-component/tab auth refresh listener: update socket credentials dynamically
    const handleTokenRefreshed = (event) => {
      const freshToken = event.detail?.token || storage.getAccessToken();
      if (newSocket && freshToken) {
        newSocket.auth = { token: freshToken };
        if (!newSocket.connected) {
          newSocket.connect();
        }
      }
    };

    // Cleanly disconnect real-time socket upon application logout
    const handleAuthLogout = () => {
      if (newSocket) {
        newSocket.disconnect();
      }
      setSocket(null);
    };

    window.addEventListener('zeitnah:auth:token-refreshed', handleTokenRefreshed);
    window.addEventListener('zeitnah:auth:logout', handleAuthLogout);

    return () => {
      active = false;
      window.removeEventListener('zeitnah:auth:token-refreshed', handleTokenRefreshed);
      window.removeEventListener('zeitnah:auth:logout', handleAuthLogout);
      if (newSocket) {
        newSocket.disconnect();
      }
    };
  }, [currentUserId, queryClient, toast]);

  // ── 4. Mutations ──
  const markAsReadMutation = useMutation({
    mutationFn: (id) => notificationService.markAsRead(id),
    onMutate: async (id) => {
      // Optimistically decrement unread count badge
      queryClient.setQueryData(['notifications', 'unread-count'], (old = 0) => Math.max(0, Number(old) - 1));

      // Optimistically mark notification as read in all active notifications queries
      queryClient.setQueriesData({ queryKey: ['notifications'] }, (old) => {
        if (!old) return old;
        const markItem = (item) => {
          if (!item) return item;
          if (item._id === id || item.id === id) {
            return { ...item, isRead: true, readAt: new Date().toISOString() };
          }
          return item;
        };

        if (Array.isArray(old.notifications)) {
          const updated = old.notifications.map(markItem);
          return {
            ...old,
            notifications: updated,
            data: updated,
            unreadCount: Math.max(0, (old.unreadCount || 1) - 1),
          };
        }
        if (Array.isArray(old)) {
          return old.map(markItem);
        }
        return old;
      });
    },
    onSuccess: (res) => {
      if (typeof res?.unreadCount === 'number') {
        queryClient.setQueryData(['notifications', 'unread-count'], res.unreadCount);
      }
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const markAllAsReadMutation = useMutation({
    mutationFn: (category) => notificationService.markAllAsRead(category),
    onMutate: async () => {
      // Optimistically clear unread badge
      queryClient.setQueryData(['notifications', 'unread-count'], 0);

      // Optimistically mark all items as read in cache
      queryClient.setQueriesData({ queryKey: ['notifications'] }, (old) => {
        if (!old) return old;
        const markAll = (list) =>
          Array.isArray(list)
            ? list.map((item) => ({ ...item, isRead: true, readAt: item.readAt || new Date().toISOString() }))
            : list;

        if (Array.isArray(old.notifications)) {
          const updated = markAll(old.notifications);
          return {
            ...old,
            notifications: updated,
            data: updated,
            unreadCount: 0,
          };
        }
        if (Array.isArray(old)) {
          return markAll(old);
        }
        return old;
      });
    },
    onSuccess: () => {
      queryClient.setQueryData(['notifications', 'unread-count'], 0);
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const clearReadMutation = useMutation({
    mutationFn: notificationService.clearReadNotifications,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const dismissAnnouncementMutation = useMutation({
    mutationFn: (id) => {
      const cleanId = String(id || '').trim();
      if (!cleanId || cleanId === 'undefined' || cleanId === 'null') {
        return Promise.reject(new Error('Invalid announcement identifier'));
      }
      return notificationService.dismissAnnouncement(cleanId);
    },
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['announcements', 'active'] });
      queryClient.invalidateQueries({ queryKey: ['platform-announcements'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] });
    },
  });

  const acknowledgeAnnouncementMutation = useMutation({
    mutationFn: (id) => {
      const cleanId = String(id || '').trim();
      if (!cleanId || cleanId === 'undefined' || cleanId === 'null') {
        return Promise.reject(new Error('Invalid announcement identifier'));
      }
      return notificationService.acknowledgeAnnouncement(cleanId);
    },
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['announcements', 'active'] });
      queryClient.invalidateQueries({ queryKey: ['platform-announcements'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'unread-count'] });
    },
  });

  const markAsRead = useCallback(
    (id) => markAsReadMutation.mutate(id),
    [markAsReadMutation]
  );

  const markAllAsRead = useCallback(
    (category) => markAllAsReadMutation.mutate(category),
    [markAllAsReadMutation]
  );

  const clearRead = useCallback(
    () => clearReadMutation.mutate(),
    [clearReadMutation]
  );

  const dismissAnnouncement = useCallback(
    (id) => dismissAnnouncementMutation.mutate(id),
    [dismissAnnouncementMutation]
  );

  const acknowledgeAnnouncement = useCallback(
    (id) => acknowledgeAnnouncementMutation.mutate(id),
    [acknowledgeAnnouncementMutation]
  );

  return (
    <NotificationContext.Provider
      value={{
        unreadCount,
        announcements,
        isDrawerOpen,
        setIsDrawerOpen,
        socket,
        markAsRead,
        markAllAsRead,
        clearRead,
        dismissAnnouncement,
        acknowledgeAnnouncement,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};

export default NotificationContext;
