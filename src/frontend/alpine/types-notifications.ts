// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors/** */
export interface NotificationListItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: number;
}

/** */
export interface NotificationBellState {
  open: boolean;
  unreadCount: number;
  items: NotificationListItem[];
  /** Returns the unsubscribe function used as the Alpine destroy cleanup. */
  init: () => () => void;
  refresh: () => Promise<void>;
  /** Subscribes the instance to the shared SSE dispatcher; returns its unsubscribe. */
  connect: () => () => void;
  toggle: () => void;
  iconFor: (type: string,) => string;
  markRead: (id: string,) => Promise<void>;
  markAllRead: () => Promise<void>;
  dismiss: (id: string,) => Promise<void>;
  goTo: (link: string | null,) => void;
}

/** */
export interface NotificationPrefsState {
  loaded: boolean;
  saving: boolean;
  enabled: Record<string, boolean>;
  mutedWorlds: string[];
  types: { key: string; label: string }[];
  init: () => void;
  refresh: () => Promise<void>;
  toggleType: (key: string,) => Promise<void>;
  toggleMuteWorld: (worldId: string,) => Promise<void>;
  save: () => Promise<void>;
}

/** A single notification row rendered by the notification center. */
export interface NotificationCenterItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: number;
  createdAt?: string;
}

/** Standalone notification center page component (`/views/notifications`). */
export interface NotificationCenterState {
  loaded: boolean;
  saving: boolean;
  items: NotificationCenterItem[];
  filter: "all" | "unread";
  showFilters: boolean;
  prefs: Record<string, boolean>;
  types: { key: string; label: string }[];
  init: () => void;
  refresh: () => Promise<void>;
  visible: () => NotificationCenterItem[];
  unreadCount: () => number;
  onOpen: (item: NotificationCenterItem,) => Promise<void>;
  markRead: (id: string,) => Promise<void>;
  markAllRead: () => Promise<void>;
  loadPrefs: () => Promise<void>;
  toggleType: (key: string,) => Promise<void>;
  savePrefs: () => Promise<void>;
  iconFor: (type: string,) => string;
  timeAgo: (iso: string | undefined,) => string;
}
