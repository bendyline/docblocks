import { expect } from 'chai';
import { parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import {
  parseHostReminders,
  type DocBlocksHostNotificationsAPI,
  type HostReminder,
} from '@bendyline/docblocks/host';
import { reminderBadgeCount, reminderInstant, remindersFor } from '../src/Tasks/reminders.js';
import type { TaskItem } from '../src/Tasks/task-model.js';
import { useReminderSync } from '../src/Home/useReminderSync.js';
import { advanceTime, renderHook } from './helpers/renderHook.js';

function task(path: string, fields: Partial<TaskItem> = {}): TaskItem {
  return {
    workspaceId: 'w1',
    path: parseWorkspacePath(path),
    title: path.replace(/^.*\//, '').replace(/\.md$/, ''),
    done: false,
    folder: null,
    bucket: null,
    group: '',
    pending: false,
    lastModified: '',
    ...fields,
  };
}

describe('task reminders', () => {
  // 08:30 local on Monday 23 November.
  const now = new Date(2026, 10, 23, 8, 30);
  const today = '2026-11-23';
  const names = new Map([
    ['w1', 'Personal'],
    ['w2', 'Work'],
  ]);

  it('reminds at a timed task’s time, and at the chosen time for a day', () => {
    expect(reminderInstant('2026-11-23T15:30', '09:00').getTime()).to.equal(
      new Date(2026, 10, 23, 15, 30).getTime(),
    );
    expect(reminderInstant('2026-11-24', '07:45').getTime()).to.equal(
      new Date(2026, 10, 24, 7, 45).getTime(),
    );
  });

  const plan = (items: TaskItem[], allDayTime = '09:00') =>
    remindersFor(items, { now, allDayTime, workspaceNames: names });

  it('schedules open tasks coming due in the next two weeks, soonest first', () => {
    const items = [
      task('a.md', { due: '2026-11-23' }),
      task('b.md', { due: '2026-11-23T08:00' }),
      task('c.md', { due: '2026-11-23T16:00', workspaceId: 'w2' }),
      task('d.md', { due: '2026-11-24' }),
      task('e.md', { due: '2026-11-25', done: true }),
      task('f.md', { due: '2026-12-20' }),
      task('g.md'),
    ];
    const reminders = plan(items);
    expect(reminders.map((entry) => entry.title)).to.deep.equal(['3 tasks due today', 'c', 'd']);
    expect(reminders[0]?.body).to.equal('a, b (08:00), c (16:00)');
    expect(reminders[1]?.body).to.equal('Due today at 16:00 · Work');
    // What the host will accept, and stable ids for the same tasks and times.
    expect(parseHostReminders(reminders)).to.deep.equal(reminders);
    expect(plan(items).map((entry) => entry.id)).to.deep.equal(reminders.map((entry) => entry.id));
  });

  it('words each reminder for the day it goes off, not the day it was scheduled', () => {
    // A phone may not run DocBlocks again before it does.
    const [reminder] = plan([task('d.md', { due: '2026-11-27' })]);
    expect(reminder?.at).to.equal(new Date(2026, 10, 27, 9, 0).toISOString());
    expect(reminder?.body).to.equal('Due today · Personal');
  });

  it('sums up a day once, opening the task when it is the only one and Home otherwise', () => {
    const one = plan([task('a.md', { due: '2026-11-24' })]);
    expect(one).to.have.length(1);
    expect(one[0]).to.include({ title: 'a', workspaceId: 'w1', path: 'a.md' });

    const many = plan(Array.from({ length: 7 }, (_, n) => task(`t${n}.md`, { due: '2026-11-24' })));
    expect(many).to.have.length(1);
    expect(many[0]).to.include({ title: '7 tasks due today', workspaceId: 'w1' });
    expect(many[0]?.body).to.equal('t0, t1, t2, t3, t4, and 2 more');
    expect(many[0]).to.not.have.property('path');
  });

  it('says nothing on a day when nothing is due, overdue tasks or not', () => {
    expect(plan([task('a.md', { due: '2026-11-20' }), task('b.md')])).to.deep.equal([]);
  });

  it('does not announce a task twice at once, nor again after its own reminder', () => {
    // Due at the summary's own time: the summary is its reminder.
    expect(plan([task('a.md', { due: '2026-11-24T09:00' })])).to.have.length(1);
    // Everything due that day already reminded about before the summary.
    const early = plan([task('a.md', { due: '2026-11-24T07:00' })]);
    expect(early.map((entry) => entry.at)).to.deep.equal([
      new Date(2026, 10, 24, 7, 0).toISOString(),
    ]);
  });

  it('gives the first reminder of each day the icon count for that day', () => {
    const reminders = plan([
      task('late.md', { due: '2026-11-20' }),
      task('finished.md', { due: '2026-11-20', done: true }),
      task('a.md', { due: '2026-11-24' }),
      task('b.md', { due: '2026-11-24T16:00' }),
      task('c.md', { due: '2026-11-26' }),
    ]);
    expect(reminders.map(({ title, badge }) => [title, badge])).to.deep.equal([
      ['2 tasks due today', 3],
      ['b', undefined],
      ['c', 4],
    ]);
  });

  it('keeps the longest summary within what the host accepts', () => {
    const long = plan(
      Array.from({ length: 2_000 }, (_, n) =>
        task(`${n} ${'x'.repeat(190)}.md`, { due: '2026-11-24T10:00' }),
      ),
    );
    expect(parseHostReminders(long)).to.deep.equal(long);
  });

  it('caps the set at what the host keeps', () => {
    const many = Array.from({ length: 100 }, (_, n) =>
      task(`t${n}.md`, { due: `2026-11-${String(24 + (n % 5)).padStart(2, '0')}T15:00` }),
    );
    expect(plan(many)).to.have.length(64);
  });

  it('counts what is overdue or due today for the app icon', () => {
    expect(
      reminderBadgeCount(
        [
          task('a.md', { due: '2026-11-20' }),
          task('b.md', { due: '2026-11-23T18:00' }),
          task('c.md', { due: '2026-11-24' }),
          task('d.md', { due: '2026-11-22', done: true }),
        ],
        today,
      ),
    ).to.equal(2);
  });
});

describe('keeping the host’s reminders in step', () => {
  // Within the next two weeks of the real clock, which the hook reads.
  const soon = new Date(Date.now() + 2 * 86_400_000);
  const due = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;

  function notifications() {
    const sent: (readonly HostReminder[])[] = [];
    const badges: number[] = [];
    const api: DocBlocksHostNotificationsAPI = {
      status: async () => 'available',
      requestPermission: async () => 'available',
      syncReminders: async (reminders) => {
        sent.push(reminders);
      },
      setBadge: async (count) => {
        badges.push(count);
      },
    };
    return { api, sent, badges };
  }

  it('keeps the host’s set while the tasks are unknown, and cancels it only when turned off', async () => {
    const { api, sent, badges } = notifications();
    const props = {
      notifications: api,
      enabled: true,
      allDayTime: '09:00',
      items: [task('Tasks/Active/Call the plumber.md', { due })],
      workspaceNames: new Map<string, string>(),
      today: due,
      ready: false,
      debounceMs: 0,
    };
    const hook = await renderHook(useReminderSync, props);
    await advanceTime(5);
    expect(sent).to.deep.equal([]);
    await hook.rerender({ ...props, ready: true });
    await advanceTime(5);
    expect(sent.map((set) => set.map((reminder) => reminder.title))).to.deep.equal([
      ['Call the plumber'],
    ]);
    expect(badges).to.deep.equal([1]);
    // A loose file opened from the OS: no tasks can be read, and none are cancelled.
    await hook.rerender({ ...props, ready: false, items: [] });
    await advanceTime(5);
    expect(sent).to.have.length(1);
    await hook.rerender({ ...props, ready: false, items: [], enabled: false });
    await advanceTime(5);
    expect(sent.at(-1)).to.deep.equal([]);
    expect(badges).to.deep.equal([1, 0]);
    await hook.unmount();
  });
});
