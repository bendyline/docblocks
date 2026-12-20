/**
 * `host.notifications` in the renderer: reminders and the app icon's count,
 * over IPC. Values cross the boundary parsed on both sides.
 */

import {
  parseBadgeCount,
  parseHostReminders,
  parseNotificationPermission,
  type DocBlocksHostNotificationsAPI,
} from '@bendyline/docblocks/host';
import { NOTIFICATIONS_CHANNELS } from '@bendyline/docblocks/host/ipc';

export interface NotificationsIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

export function createNotificationsApi(ipc: NotificationsIpc): DocBlocksHostNotificationsAPI {
  return {
    status: async () =>
      parseNotificationPermission(await ipc.invoke(NOTIFICATIONS_CHANNELS.status.name)),
    requestPermission: async () =>
      parseNotificationPermission(await ipc.invoke(NOTIFICATIONS_CHANNELS.requestPermission.name)),
    syncReminders: async (reminders) => {
      await ipc.invoke(NOTIFICATIONS_CHANNELS.syncReminders.name, parseHostReminders(reminders));
    },
    setBadge: async (count) => {
      await ipc.invoke(NOTIFICATIONS_CHANNELS.setBadge.name, parseBadgeCount(count));
    },
  };
}
