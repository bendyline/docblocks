/**
 * The switch for reminders of what is due, shown in Settings › Notifications
 * and at the foot of Home, and the offer Home makes while the device has not
 * been asked to allow them.
 */

import type { NotificationPermission } from '@bendyline/docblocks/host';
import type { ReminderPreferences } from '../preferences/reminders.js';

/** The person's switch for reminders, which Settings and Home both show. */
export interface ReminderSwitch {
  /**
   * What this device can do: its own notifications and the app icon's count,
   * or only the count (a browser, for the installed web app).
   */
  readonly delivers: 'notifications' | 'icon-count';
  readonly preferences: ReminderPreferences;
  /**
   * What the operating system lets DocBlocks show; null until it has said, and
   * where only the count is offered. Separate from the switch, so a phone that
   * has not been asked yet, or was told no, still shows what the person chose.
   */
  readonly permission: NotificationPermission | null;
  /** Something is due, and the operating system has yet to be asked. */
  readonly waitingForPermission: boolean;
  readonly change: (next: ReminderPreferences) => void;
  /** Have the operating system ask. Only ever call from a gesture. */
  readonly allow: () => void;
}

/** What stands between the switch being on and a reminder showing, if anything. */
function permissionProblem({ preferences, permission }: ReminderSwitch): string {
  if (!preferences.enabled) return '';
  switch (permission) {
    case 'prompt':
      return 'This device has not allowed DocBlocks to notify you yet.';
    case 'denied':
      return 'Notifications are turned off for DocBlocks in this device’s system settings. Turn them on there to be reminded.';
    case 'unavailable':
      return 'This device cannot show notifications.';
    default:
      return '';
  }
}

export function ReminderControls({
  reminders,
  labelClassName,
  hintClassName,
}: {
  reminders: ReminderSwitch;
  labelClassName: string;
  hintClassName: string;
}) {
  const { delivers, preferences, permission, change, allow } = reminders;
  const onlyCount = delivers === 'icon-count';
  return (
    <>
      <label className={labelClassName}>
        <input
          type="checkbox"
          checked={preferences.enabled}
          onChange={(event) => change({ ...preferences, enabled: event.target.checked })}
        />
        {onlyCount ? 'Count what is due on the app icon' : 'Remind me when tasks are due'}
      </label>
      {onlyCount && (
        <p className={hintClassName}>
          Tasks overdue or due today, counted when DocBlocks is installed as an app. The desktop and
          phone apps also remind you each day.
        </p>
      )}
      {preferences.enabled && !onlyCount && (
        <>
          <label className={labelClassName}>
            Each day, tell me what is due at
            <input
              type="time"
              className="db-properties-input"
              value={preferences.allDayTime}
              onChange={(event) => {
                if (event.target.value) change({ ...preferences, allDayTime: event.target.value });
              }}
            />
          </label>
          <p className={hintClassName}>
            A task with a time also has its own reminder. The app icon counts what is overdue or due
            today.
          </p>
        </>
      )}
      {/* Stays mounted while empty, so an answer that arrives later is announced. */}
      <p className={hintClassName} role="status">
        {permissionProblem(reminders)}
      </p>
      {preferences.enabled && permission === 'prompt' && (
        <button type="button" className="db-settings-action" onClick={allow}>
          Allow notifications
        </button>
      )}
    </>
  );
}

export function ReminderSettingsControls({ reminders }: { reminders: ReminderSwitch }) {
  return (
    <fieldset className="db-settings-fieldset">
      <legend className="db-settings-legend">Tasks and due dates</legend>
      <ReminderControls
        reminders={reminders}
        labelClassName="db-settings-checkbox"
        hintClassName="db-settings-hint"
      />
    </fieldset>
  );
}

/**
 * Reminders are on until turned off, but a phone shows none until it has been
 * asked, which only a tap may do. Home offers that once something is due.
 */
export function ReminderPermissionOffer({ reminders }: { reminders: ReminderSwitch }) {
  return (
    <section className="db-page-offer" aria-label="Reminders">
      <p className="db-page-offer-text">
        DocBlocks can tell you each day what is due, once this device allows its notifications.
      </p>
      <div className="db-page-offer-actions">
        <button type="button" className="db-page-primary" onClick={reminders.allow}>
          Allow notifications
        </button>
        <button
          type="button"
          className="db-page-link"
          onClick={() => reminders.change({ ...reminders.preferences, enabled: false })}
        >
          No reminders
        </button>
      </div>
    </section>
  );
}
