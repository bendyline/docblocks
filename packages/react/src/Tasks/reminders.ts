/**
 * Which reminders to schedule for the coming days: each day something is due,
 * one summary of it at the person's chosen time, and each task due at a time
 * again at that time. The host keeps and fires them; this only decides what
 * they are.
 */

import { NOTIFICATION_LIMITS, type HostReminder } from '@bendyline/docblocks/host';
import { dueDate, dueTime, type LocalDate } from '@bendyline/docblocks/properties';
import { compareTasks, type TaskItem } from './task-model.js';

export const REMINDER_DAYS_AHEAD = 14;

/** A summary names this many tasks, each cut to this length, then counts the rest. */
const SUMMARY_NAMES = 5;
const SUMMARY_NAME_CHARACTERS = 60;

type DatedTask = TaskItem & { readonly due: string };

function hash(text: string, seed: number): string {
  let value = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, '0');
}

/** The local instant a due value comes round, reminding all-day tasks at `allDayTime`. */
export function reminderInstant(due: string, allDayTime: string): Date {
  const [year, month, day] = dueDate(due).split('-').map(Number) as [number, number, number];
  const [hours, minutes] = (dueTime(due) ?? allDayTime).split(':').map(Number) as [number, number];
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}

/** One task's words. "Today" is the day it goes off, which is always the day it is due. */
function taskWords(
  item: DatedTask,
  workspaceNames: ReadonlyMap<string, string>,
): Pick<HostReminder, 'title' | 'body' | 'workspaceId' | 'path'> {
  const time = dueTime(item.due);
  return {
    title: item.title.slice(0, NOTIFICATION_LIMITS.maxTitleCharacters),
    body: [time ? `Due today at ${time}` : 'Due today', workspaceNames.get(item.workspaceId)]
      .filter(Boolean)
      .join(' · ')
      .slice(0, NOTIFICATION_LIMITS.maxBodyCharacters),
    workspaceId: item.workspaceId,
    path: item.path,
  };
}

/** A day's summary: the task itself when it is the only one, else a count and the names. */
function summaryWords(
  due: readonly DatedTask[],
  workspaceNames: ReadonlyMap<string, string>,
): Pick<HostReminder, 'title' | 'body' | 'workspaceId' | 'path'> {
  const first = due[0]!;
  if (due.length === 1) return taskWords(first, workspaceNames);
  const names = due.slice(0, SUMMARY_NAMES).map((item) => {
    const name =
      item.title.length > SUMMARY_NAME_CHARACTERS
        ? `${item.title.slice(0, SUMMARY_NAME_CHARACTERS - 1).trimEnd()}…`
        : item.title;
    const time = dueTime(item.due);
    return time ? `${name} (${time})` : name;
  });
  const more = due.length - names.length;
  return {
    title: `${due.length} tasks due today`,
    body: more > 0 ? `${names.join(', ')}, and ${more} more` : names.join(', '),
    workspaceId: first.workspaceId,
  };
}

export function remindersFor(
  items: readonly TaskItem[],
  options: {
    readonly now: Date;
    readonly allDayTime: string;
    readonly workspaceNames: ReadonlyMap<string, string>;
  },
): HostReminder[] {
  const { allDayTime, workspaceNames } = options;
  const now = options.now.getTime();
  const horizon = now + REMINDER_DAYS_AHEAD * 86_400_000;

  const days = new Map<LocalDate, DatedTask[]>();
  for (const item of items) {
    if (item.done || !item.due || item.pending) continue;
    const day = dueDate(item.due);
    const due = days.get(day);
    if (due) due.push(item as DatedTask);
    else days.set(day, [item as DatedTask]);
  }

  const reminders: Array<{ at: number; day: LocalDate; reminder: HostReminder }> = [];
  const add = (day: LocalDate, at: number, reminder: Omit<HostReminder, 'at'>) => {
    if (at <= now || at > horizon) return;
    reminders.push({ at, day, reminder: { ...reminder, at: new Date(at).toISOString() } });
  };
  for (const [day, due] of days) {
    const summaryAt = reminderInstant(day, allDayTime).getTime();
    let toSummarize = false;
    for (const item of due) {
      const at = reminderInstant(item.due, allDayTime).getTime();
      if (at >= summaryAt) toSummarize = true;
      // The summary speaks for a task due at the very time it goes off.
      if (at === summaryAt) continue;
      const key = `${item.workspaceId}\u0000${item.path}\u0000${item.due}`;
      add(day, at, {
        id: `r-${hash(key, 0x811c9dc5)}${hash(key, 0x01234567)}`,
        ...taskWords(item, workspaceNames),
      });
    }
    // Nothing to say when every task due that day has had its own reminder.
    if (toSummarize) {
      add(day, summaryAt, {
        id: `day-${day}T${allDayTime}`,
        ...summaryWords(due.sort(compareTasks), workspaceNames),
      });
    }
  }

  const counted = new Set<LocalDate>();
  return reminders
    .sort((left, right) => left.at - right.at)
    .slice(0, NOTIFICATION_LIMITS.maxReminders)
    .map(({ day, reminder }) => {
      if (counted.has(day)) return reminder;
      counted.add(day);
      return {
        ...reminder,
        badge: Math.min(reminderBadgeCount(items, day), NOTIFICATION_LIMITS.maxBadge),
      };
    });
}

/** The number on the app icon on a given day: open tasks overdue or due that day. */
export function reminderBadgeCount(items: readonly TaskItem[], day: LocalDate): number {
  let count = 0;
  for (const item of items) {
    // Dates are `YYYY-MM-DD`, so they compare as text.
    if (!item.done && item.due && dueDate(item.due) <= day) count += 1;
  }
  return count;
}
