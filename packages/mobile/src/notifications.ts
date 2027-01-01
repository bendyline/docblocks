/**
 * `host.notifications` on the phones: reminders scheduled with the operating
 * system, through Capacitor's local notifications plugin, so they go off with
 * the app closed. Tapping one opens its document, or Home for a day's summary.
 *
 * The app icon's count: iOS shows the number DocBlocks sets, now and with each
 * notification that carries one. Android has no such number. Its launchers
 * mark the icon with a dot, or a count, for the notifications in the shade, so
 * there the count goes with the notification, and nothing being due any more
 * clears the shade.
 *
 * The plugin is reached by name, so its web half never enters the bundle. A
 * build without its native half (a web preview) gets null from
 * `installMobileNotifications` and the host has no reminders, which the shell
 * reads as "this device cannot remind".
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { LocalNotificationsPlugin as PublishedLocalNotifications } from '@capacitor/local-notifications';
import {
  parseBadgeCount,
  parseHostReminders,
  type DocBlocksHostNotificationsAPI,
  type HostReminder,
  type NotificationPermission,
  type OpenRequest,
} from '@bendyline/docblocks/host';
import { native } from './native';

type DisplayPermission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

/** The part of `@capacitor/local-notifications` DocBlocks uses. */
export interface LocalNotificationsPlugin {
  checkPermissions(): Promise<{ display: DisplayPermission }>;
  requestPermissions(): Promise<{ display: DisplayPermission }>;
  schedule(options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      largeBody?: string;
      badge?: number;
      schedule: { at: Date; allowWhileIdle?: boolean };
      extra?: Record<string, string>;
      isExactNotification?: boolean;
    }>;
  }): Promise<unknown>;
  getPending(): Promise<{ notifications: Array<{ id: number }> }>;
  cancel(options: { notifications: Array<{ id: number }> }): Promise<void>;
  removeAllDeliveredNotifications(): Promise<void>;
  addListener(
    event: 'localNotificationActionPerformed',
    listener: (action: { notification: { extra?: unknown } }) => void,
  ): Promise<PluginListenerHandle>;
}

export const LOCAL_NOTIFICATIONS_PLUGIN = 'LocalNotifications';

function permission(display: DisplayPermission): NotificationPermission {
  return display === 'granted' ? 'available' : display === 'denied' ? 'denied' : 'prompt';
}

/** A positive 31-bit id for a reminder, as the plugin wants. */
export function notificationId(reminderId: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < reminderId.length; index += 1) {
    value ^= reminderId.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 1 || 1;
}

/** What a tapped notification opens, or null when it does not say. */
export function openRequestFromExtra(extra: unknown): OpenRequest | null {
  if (typeof extra !== 'object' || extra === null) return null;
  const { workspaceId, path } = extra as Record<string, unknown>;
  if (typeof workspaceId !== 'string' || !workspaceId) return null;
  if (path === undefined) return { kind: 'workspace-home', workspaceId };
  if (typeof path !== 'string' || !path) return null;
  if (path.startsWith('/') || path.split('/').some((part) => part === '' || part === '..')) {
    return null;
  }
  return { kind: 'workspace-file', workspaceId, path: `/${path}` };
}

export function createMobileNotifications(
  plugin: LocalNotificationsPlugin,
  onOpen: (request: OpenRequest) => void,
  /** Puts a number on the app icon, where the system lets an app do so (iOS). */
  setIconCount?: (count: number) => Promise<void>,
): DocBlocksHostNotificationsAPI {
  void plugin
    .addListener('localNotificationActionPerformed', (action) => {
      const request = openRequestFromExtra(action.notification.extra);
      if (request) onOpen(request);
    })
    .catch(() => undefined);
  return {
    status: async () => permission((await plugin.checkPermissions()).display),
    requestPermission: async () => permission((await plugin.requestPermissions()).display),
    syncReminders: async (value) => {
      const reminders: HostReminder[] = parseHostReminders(value);
      // Every pending notification is one of ours: replace the whole set.
      const pending = (await plugin.getPending()).notifications;
      if (pending.length > 0) {
        await plugin.cancel({ notifications: pending.map(({ id }) => ({ id })) });
      }
      const now = Date.now();
      const upcoming = reminders.filter((reminder) => Date.parse(reminder.at) > now);
      if (upcoming.length === 0) return;
      await plugin.schedule({
        notifications: upcoming.map((reminder) => ({
          id: notificationId(reminder.id),
          title: reminder.title,
          body: reminder.body,
          // Android cuts a body to one line unless it is also given as this.
          ...(reminder.body ? { largeBody: reminder.body } : {}),
          ...(reminder.badge === undefined ? {} : { badge: reminder.badge }),
          schedule: { at: new Date(reminder.at), allowWhileIdle: true },
          extra: {
            workspaceId: reminder.workspaceId,
            ...(reminder.path === undefined ? {} : { path: reminder.path }),
          },
          // Inexact on Android: a reminder may arrive some minutes late on an
          // idle phone. Exact (the plugin's default) opens the system "Alarms &
          // reminders" settings on every schedule until the person allows
          // exact alarms, and this runs at each launch. The app's manifest
          // removes SCHEDULE_EXACT_ALARM to match. iOS ignores the field.
          isExactNotification: false,
        })),
      });
    },
    setBadge: async (value) => {
      const count = parseBadgeCount(value);
      // Nothing is due any more, so whatever is still in the shade is done with.
      if (count === 0) await plugin.removeAllDeliveredNotifications();
      await setIconCount?.(count);
    },
  };
}

/** The phone's notifications, or null when the app does not include the plugin. */
export function installMobileNotifications(
  onOpen: (request: OpenRequest) => void,
): DocBlocksHostNotificationsAPI | null {
  if (!Capacitor.isPluginAvailable(LOCAL_NOTIFICATIONS_PLUGIN)) return null;
  // Registered under the published type, so a plugin release that changes the
  // part DocBlocks uses fails the typecheck here.
  return createMobileNotifications(
    registerPlugin<PublishedLocalNotifications>(LOCAL_NOTIFICATIONS_PLUGIN),
    onOpen,
    Capacitor.getPlatform() === 'ios' ? (count) => native.setBadge({ count }) : undefined,
  );
}
