import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  maybeGetDocBlocksHost,
  type DocBlocksHostNotificationsAPI,
  type NotificationPermission,
} from '@bendyline/docblocks/host';
import type { LocalDate } from '@bendyline/docblocks/properties';
import {
  loadReminderPreferences,
  saveReminderPreferences,
  type ReminderPreferences,
} from '../preferences/reminders.js';
import type { ReminderSwitch } from '../Settings/ReminderSettings.js';
import type { TaskItem } from '../Tasks/task-model.js';
import type { WorkspaceSummary } from './useHomeDigests.js';
import { browserHasAppBadge, useReminderSync } from './useReminderSync.js';

/** The operating system's answer, read again whenever the app comes back into view. */
function useNotificationPermission(notifications: DocBlocksHostNotificationsAPI | null) {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const latest = useRef(0);
  const read = useCallback((ask: () => Promise<NotificationPermission>) => {
    const turn = (latest.current += 1);
    void ask()
      .catch(() => 'unavailable' as const)
      .then((answer) => {
        if (turn === latest.current) setPermission(answer);
      });
  }, []);

  useEffect(() => {
    if (!notifications) return;
    const readStatus = () => {
      // The person may have been to the system's settings in between.
      if (document.visibilityState === 'visible') read(() => notifications.status());
    };
    read(() => notifications.status());
    document.addEventListener('visibilitychange', readStatus);
    return () => {
      latest.current += 1;
      document.removeEventListener('visibilitychange', readStatus);
    };
  }, [notifications, read]);

  const allow = useCallback(() => {
    if (notifications) read(() => notifications.requestPermission());
  }, [notifications, read]);
  return { permission, allow };
}

/**
 * The shell's reminders: every workspace's open tasks, from the open one's
 * index and the others' digests, handed to the host whenever they change, and
 * the person's switch for them.
 */
export function useReminders(input: {
  readonly workspaceId: string | null;
  readonly workspaceName: string | undefined;
  /** The open workspace's tasks. */
  readonly items: readonly TaskItem[];
  readonly otherWorkspaces: readonly WorkspaceSummary[];
  readonly today: LocalDate;
  /** Whether the open workspace's tasks are known (see useReminderSync). */
  readonly ready: boolean;
  /** How long changes settle before they are sent; tests shorten it. */
  readonly debounceMs?: number;
}): {
  /** Every workspace's name by its id, the open one's included. */
  readonly workspaceNames: ReadonlyMap<string, string>;
  /** Null where this device has nothing to switch. */
  readonly reminders: ReminderSwitch | null;
} {
  const { workspaceId, workspaceName, items: openItems, otherWorkspaces, today, ready } = input;
  const notifications = maybeGetDocBlocksHost()?.notifications ?? null;
  const [preferences, setPreferences] = useState(loadReminderPreferences);
  const { permission, allow } = useNotificationPermission(notifications);

  const { items, workspaceNames } = useMemo(() => {
    const names = new Map<string, string>();
    if (workspaceId) names.set(workspaceId, workspaceName ?? '');
    const all: TaskItem[] = [...openItems];
    for (const summary of otherWorkspaces) {
      names.set(summary.workspaceId, summary.name);
      if (summary.digest) all.push(...summary.digest.items);
    }
    return { items: all, workspaceNames: names };
  }, [openItems, otherWorkspaces, workspaceId, workspaceName]);

  useReminderSync({
    notifications,
    // Only turning reminders off cancels them. A loose file opened from the
    // OS, or no workspace yet, leaves the tasks unknown: the kept set stands.
    enabled: preferences.enabled,
    allDayTime: preferences.allDayTime,
    items,
    workspaceNames,
    today,
    // A phone refuses reminders it has not allowed, so they wait for it to.
    ready: ready && (!notifications || permission === 'available'),
    debounceMs: input.debounceMs,
  });

  const { enabled } = preferences;
  const change = useCallback(
    (next: ReminderPreferences) => {
      setPreferences(next);
      saveReminderPreferences(next);
      if (next.enabled && !enabled) allow();
    },
    [enabled, allow],
  );
  const waitingForPermission =
    enabled && permission === 'prompt' && items.some((item) => !item.done && item.due);
  const delivers = notifications
    ? ('notifications' as const)
    : browserHasAppBadge()
      ? ('icon-count' as const)
      : null;
  const reminders = useMemo(
    () => delivers && { delivers, preferences, permission, waitingForPermission, change, allow },
    [delivers, preferences, permission, waitingForPermission, change, allow],
  );
  return { workspaceNames, reminders };
}
