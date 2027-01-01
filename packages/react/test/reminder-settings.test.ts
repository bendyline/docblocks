/**
 * The switch for reminders: on until turned off, kept apart from what the
 * operating system allows, which only a tap may ask for.
 */
import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import type { HostReminder, NotificationPermission } from '@bendyline/docblocks/host';
import { useReminders } from '../src/Home/useReminders.js';
import {
  loadReminderPreferences,
  saveReminderPreferences,
  type ReminderPreferences,
} from '../src/preferences/reminders.js';
import {
  ReminderPermissionOffer,
  ReminderSettingsControls,
  type ReminderSwitch,
} from '../src/Settings/ReminderSettings.js';
import type { TaskItem } from '../src/Tasks/task-model.js';
import { advanceTime, renderHook } from './helpers/renderHook.js';

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const STORAGE_KEY = 'docblocks:reminders';

/** Within the next two weeks of the real clock, which the hook reads. */
const soon = new Date(Date.now() + 2 * 86_400_000);
const due = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;

function task(fields: Partial<TaskItem> = {}): TaskItem {
  return {
    workspaceId: 'w1',
    path: parseWorkspacePath('Tasks/Active/Call the plumber.md'),
    title: 'Call the plumber',
    done: false,
    folder: null,
    bucket: null,
    group: '',
    pending: false,
    lastModified: '',
    due,
    ...fields,
  };
}

const INPUT = {
  workspaceId: 'w1',
  workspaceName: 'Personal',
  items: [task()],
  otherWorkspaces: [],
  today: due,
  ready: true,
  debounceMs: 0,
};

/** A device whose permission starts as `initial`; asking it answers `answer`. */
function installDevice(initial: NotificationPermission, answer: NotificationPermission = initial) {
  let current = initial;
  const device = {
    asked: 0,
    sent: [] as (readonly HostReminder[])[],
    badges: [] as number[],
    /** The person changes it in the system's own settings. */
    set: (next: NotificationPermission) => {
      current = next;
    },
  };
  (globalThis as { docBlocksHost?: unknown }).docBlocksHost = {
    env: { surface: 'capacitor', surfaceLabel: 'DocBlocks', platform: 'android' },
    notifications: {
      status: async () => current,
      requestPermission: async () => {
        device.asked += 1;
        current = answer;
        return current;
      },
      syncReminders: async (reminders: readonly HostReminder[]) => {
        device.sent.push(reminders);
      },
      setBadge: async (count: number) => {
        device.badges.push(count);
      },
    },
  };
  return device;
}

describe('the reminders switch', () => {
  beforeEach(() => localStorage.removeItem(STORAGE_KEY));
  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    delete (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
    delete (navigator as { setAppBadge?: unknown }).setAppBadge;
  });

  it('is on until the person turns it off, and stays off then', () => {
    expect(loadReminderPreferences()).to.deep.equal({ enabled: true, allDayTime: '09:00' });
    saveReminderPreferences({ enabled: false, allDayTime: '07:30' });
    expect(loadReminderPreferences()).to.deep.equal({ enabled: false, allDayTime: '07:30' });
    localStorage.setItem(STORAGE_KEY, '{"enabled":"no","allDayTime":"25:00"}');
    expect(loadReminderPreferences()).to.deep.equal({ enabled: true, allDayTime: '09:00' });
  });

  it('reminds without being asked to where the device allows it', async () => {
    const device = installDevice('available');
    const hook = await renderHook(useReminders, INPUT);
    await advanceTime(5);
    expect(device.sent.map((set) => set.map((reminder) => reminder.title))).to.deep.equal([
      ['Call the plumber'],
    ]);
    expect(device.badges).to.deep.equal([1]);
    expect(device.asked).to.equal(0);
    expect(hook.result.current.reminders?.waitingForPermission).to.equal(false);
    await hook.unmount();
  });

  it('waits on a phone until a tap lets it ask, then sends what is due', async () => {
    const device = installDevice('prompt', 'available');
    const hook = await renderHook(useReminders, INPUT);
    await advanceTime(5);
    expect(device.asked).to.equal(0);
    expect(device.sent).to.deep.equal([]);
    expect(hook.result.current.reminders?.waitingForPermission).to.equal(true);

    await act(async () => hook.result.current.reminders?.allow());
    await advanceTime(5);
    expect(device.asked).to.equal(1);
    expect(device.sent).to.have.length(1);
    expect(hook.result.current.reminders?.waitingForPermission).to.equal(false);
    await hook.unmount();
  });

  it('has nothing to ask for while no open task is due', async () => {
    installDevice('prompt');
    const { due: _due, ...undated } = task();
    const hook = await renderHook(useReminders, {
      ...INPUT,
      items: [undated, task({ done: true })],
    });
    await advanceTime(5);
    expect(hook.result.current.reminders?.waitingForPermission).to.equal(false);
    await hook.unmount();
  });

  it('starts once the person allows notifications in the system settings', async () => {
    const device = installDevice('denied');
    const hook = await renderHook(useReminders, INPUT);
    await advanceTime(5);
    expect(device.sent).to.deep.equal([]);
    expect(hook.result.current.reminders?.preferences.enabled).to.equal(true);

    device.set('available');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await advanceTime(5);
    expect(device.sent).to.have.length(1);
    expect(device.asked).to.equal(0);
    await hook.unmount();
  });

  it('cancels everything when turned off, and asks when turned on again', async () => {
    const device = installDevice('available');
    const hook = await renderHook(useReminders, INPUT);
    await advanceTime(5);
    const change = async (next: ReminderPreferences) => {
      await act(async () => hook.result.current.reminders?.change(next));
      await advanceTime(5);
    };
    await change({ enabled: false, allDayTime: '09:00' });
    expect(device.sent.at(-1)).to.deep.equal([]);
    expect(device.badges).to.deep.equal([1, 0]);
    expect(loadReminderPreferences().enabled).to.equal(false);
    expect(device.asked).to.equal(0);

    await change({ enabled: true, allDayTime: '09:00' });
    expect(device.asked).to.equal(1);
    expect(device.sent.at(-1)).to.have.length(1);
    expect(device.badges).to.deep.equal([1, 0, 1]);
    await hook.unmount();
  });

  it('offers only the icon’s count in a browser that has one', async () => {
    const plain = await renderHook(useReminders, INPUT);
    expect(plain.result.current.reminders).to.equal(null);
    await plain.unmount();

    const counts: number[] = [];
    (navigator as { setAppBadge?: unknown }).setAppBadge = async (count: number) => {
      counts.push(count);
    };
    const hook = await renderHook(useReminders, INPUT);
    await advanceTime(5);
    expect(counts).to.deep.equal([1]);
    expect(hook.result.current.reminders).to.deep.include({
      delivers: 'icon-count',
      permission: null,
      waitingForPermission: false,
    });
    await hook.unmount();
  });
});

describe('Settings › Notifications', () => {
  let container: HTMLDivElement;
  let root: Root;
  let changes: ReminderPreferences[];
  let allowed: number;

  beforeEach(() => {
    changes = [];
    allowed = 0;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const reminders = (fields: Partial<ReminderSwitch> = {}): ReminderSwitch => ({
    delivers: 'notifications',
    preferences: { enabled: true, allDayTime: '09:00' },
    permission: 'available',
    waitingForPermission: false,
    change: (next) => void changes.push(next),
    allow: () => void (allowed += 1),
    ...fields,
  });
  const show = (fields?: Partial<ReminderSwitch>) =>
    act(async () =>
      root.render(createElement(ReminderSettingsControls, { reminders: reminders(fields) })),
    );
  const checkbox = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const status = () => container.querySelector('[role="status"]')?.textContent;
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((entry) => entry.textContent === name);

  it('turns reminders off, which hides the time', async () => {
    await show();
    expect(checkbox().checked).to.equal(true);
    expect(container.querySelector<HTMLInputElement>('input[type="time"]')?.value).to.equal(
      '09:00',
    );
    expect(status()).to.equal('');
    await act(async () => checkbox().click());
    expect(changes).to.deep.equal([{ enabled: false, allDayTime: '09:00' }]);

    await show({ preferences: { enabled: false, allDayTime: '09:00' }, permission: 'denied' });
    expect(container.querySelector('input[type="time"]')).to.equal(null);
    expect(status()).to.equal('');
  });

  it('says what stops reminders from showing, and offers to ask', async () => {
    await show({ permission: 'denied' });
    expect(status()).to.contain('system settings');
    expect(button('Allow notifications')).to.equal(undefined);
    await show({ permission: 'prompt' });
    expect(status()).to.contain('has not allowed DocBlocks to notify you yet');
    await act(async () => button('Allow notifications')?.click());
    expect(allowed).to.equal(1);
  });

  it('is a switch for the count alone in a browser', async () => {
    await show({ delivers: 'icon-count', permission: null });
    expect(container.querySelector('label')?.textContent).to.equal(
      'Count what is due on the app icon',
    );
    expect(container.querySelector('input[type="time"]')).to.equal(null);
  });

  it('lets Home’s offer be taken or refused for good', async () => {
    await act(async () =>
      root.render(createElement(ReminderPermissionOffer, { reminders: reminders() })),
    );
    await act(async () => button('Allow notifications')?.click());
    expect(allowed).to.equal(1);
    await act(async () => button('No reminders')?.click());
    expect(changes).to.deep.equal([{ enabled: false, allDayTime: '09:00' }]);
  });
});
