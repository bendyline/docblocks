import { useRef, useEffect, useMemo, useState } from 'react';
import { findJournalEntry, kindFoldersOf } from '@bendyline/docblocks/folders';
import { daysBetween, dueDate } from '@bendyline/docblocks/properties';
import { JobStarters } from '../components/JobStarters.js';
import { SearchIcon } from '../icons.js';
import { useSearchText } from '../WorkspaceSearch/search-text-store.js';
import { sectionTasks, type TaskItem } from '../Tasks/task-model.js';
import { loadLaunchView, saveLaunchView } from '../preferences/launch-view.js';
import { loadRecentDocuments } from '../WorkspaceIndex/recent-documents.js';
import { recentDocuments } from './home-digest.js';
import { HomeModules, type HomeModule } from './HomeModules.js';
import { folderModulesToOffer } from './module-offers.js';
import { PageFrame, PageSection } from './PageFrame.js';
import type { ShellPageContext } from './page-context.js';
import { PhoneInboxOffer } from './PhoneInboxOffer.js';
import { DocumentName, RecentlyEdited } from './RecentlyEdited.js';
import { madeAgo } from './time-words.js';
import { TaskRow } from './TaskRow.js';
import type { WorkspaceSummary } from './useHomeDigests.js';
import { useWorkspaceTasks } from './useWorkspaceTasks.js';
import { NewVoiceNoteButton } from '../VoiceNotes/NewVoiceNoteButton.js';

/**
 * How current another workspace's lines are. One with no digest yet is
 * read in the background in turn, so it says so until a read fails.
 */
function readState(summary: WorkspaceSummary, now: number): string {
  if (summary.refreshing) return 'Reading…';
  if (summary.digest) return `As of ${madeAgo(summary.digest.madeAt, now)}`;
  if (summary.problem === 'needs-permission') {
    return 'DocBlocks needs your permission to read this folder again.';
  }
  if (summary.problem === 'unreadable') return "DocBlocks couldn't read it just now.";
  return 'Reading…';
}

/** Each other workspace, with what is due there now, from its last digest. */
function dueElsewhere(summaries: readonly WorkspaceSummary[], today: string) {
  return summaries.map((summary) => {
    const items = summary.digest
      ? sectionTasks(summary.digest.items, today)
      : { overdue: [], today: [] };
    return { summary, due: [...items.overdue, ...items.today] };
  });
}

/**
 * A box at the top of Home for searching every workspace. It shares the
 * sidebar search pane's query, so the pane's matches follow what is typed here.
 */
function HomeSearch({
  search,
  results,
  placeholder,
}: {
  search: NonNullable<ShellPageContext['workspaceSearch']>;
  results: ShellPageContext['searchResults'];
  placeholder: string;
}) {
  const text = useSearchText(search.store);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape' && text) {
          event.preventDefault();
          search.input('');
          field.current?.focus();
        }
      }}
    >
      <form
        role="search"
        className="db-home-search"
        onSubmit={(event) => {
          event.preventDefault();
          if (results) list.current?.querySelector<HTMLElement>('.db-search-document')?.focus();
          else if (text.trim()) search.submit();
        }}
      >
        <span className="db-home-search-icon" aria-hidden="true">
          <SearchIcon />
        </span>
        <input
          type="search"
          ref={field}
          className="db-home-search-input"
          aria-label={placeholder}
          placeholder={placeholder}
          spellCheck={false}
          enterKeyHint="search"
          value={text}
          onChange={(event) => search.input(event.target.value)}
        />
      </form>
      {results && text.trim() && (
        <div className="db-home-results" ref={list}>
          {results}
          <button type="button" className="db-page-link" onClick={search.submit}>
            Search options
          </button>
        </div>
      )}
    </div>
  );
}

function RemindersControl({
  reminders,
}: {
  reminders: NonNullable<ShellPageContext['reminders']>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const { preferences, change } = reminders;
  return (
    <div className="db-home-reminders">
      <label className="db-home-launch">
        <input
          type="checkbox"
          checked={preferences.enabled}
          onChange={(event) => {
            setProblem(null);
            void change({ ...preferences, enabled: event.target.checked }).then(setProblem);
          }}
        />
        Remind me when tasks are due
      </label>
      {preferences.enabled && (
        <label className="db-home-launch">
          For tasks due on a day, remind me at
          <input
            type="time"
            className="db-properties-input"
            value={preferences.allDayTime}
            onChange={(event) => {
              if (event.target.value)
                void change({ ...preferences, allDayTime: event.target.value });
            }}
          />
        </label>
      )}
      {problem && (
        <p className="db-properties-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
      null
  );
}

const TODAY_LIMIT = 12;
const SOON_DAYS = 7;
const SOON_LIMIT = 8;
const RECENT_LIMIT = 6;

function longDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function HomePage({ context }: { context: ShellPageContext }) {
  const { index, workspaceId, generation, today, actions } = context;
  const { kindFolders, documents, items } = useWorkspaceTasks(index, workspaceId, generation);
  const sections = useMemo(() => sectionTasks(items, today), [items, today]);
  const tasksFolder = kindFoldersOf(kindFolders, 'tasks')[0] ?? null;
  const journal = kindFoldersOf(kindFolders, 'journal')[0] ?? null;
  const unfiled = kindFoldersOf(kindFolders, 'unfiled')[0] ?? null;

  const dueNow = [...sections.overdue, ...sections.today];
  const soon = sections.upcoming.filter(
    (item) => item.due && daysBetween(today, dueDate(item.due)) <= SOON_DAYS,
  );
  const openCount = items.filter((item) => !item.done).length;
  const unfiledCount = unfiled
    ? documents.filter((document) => document.path.startsWith(`${unfiled.path}/`)).length
    : 0;
  const todaysEntry = journal
    ? findJournalEntry(
        journal.path,
        documents.map((document) => document.path),
        today,
      )
    : null;
  // Read once each time Home is shown: recent documents change only as documents open.
  const recentPaths = useMemo(() => loadRecentDocuments(workspaceId), [workspaceId]);
  const recent = useMemo(() => {
    const byPath = new Map(documents.map((document) => [document.path, document]));
    return recentPaths
      .map((path) => byPath.get(path.replace(/^\/+/, '') as never))
      .filter((document) => document !== undefined)
      .slice(0, RECENT_LIMIT);
  }, [recentPaths, documents]);

  const toggle = actions
    ? (item: TaskItem) => (item.done ? actions.reopen(item) : actions.complete(item))
    : null;
  const open = (item: TaskItem) => context.openDocument(`/${item.path}`);
  const modules = useMemo(() => {
    const offers: HomeModule[] = [];
    // Absent folders may simply be unseen while the workspace is listed.
    if (actions && !context.listing) {
      const here = kindFolders.map((folder) => folder.settings.kind);
      for (const kind of folderModulesToOffer(here, context.otherWorkspaces)) {
        offers.push({ id: kind, onAdd: () => void actions.setUp(kind) });
      }
    }
    const features = context.featureOffers;
    if (features?.ai) offers.push({ id: 'ai', onAdd: features.ai });
    if (features?.dictation) offers.push({ id: 'dictation', onAdd: features.dictation });
    if (features?.narration) offers.push({ id: 'narration', onAdd: features.narration });
    if (features?.quickJot) offers.push({ id: 'quick-jot', onAdd: features.quickJot });
    if (features?.voiceNotes) offers.push({ id: 'voice-notes', onAdd: features.voiceNotes });
    return offers;
  }, [actions, context.listing, kindFolders, context.otherWorkspaces, context.featureOffers]);

  // The open workspace's card follows its live index, by the digest's own rule.
  const editedHere = useMemo(() => recentDocuments(documents), [documents]);

  const [openHomeAtLaunch, setOpenHomeAtLaunch] = useState(() => loadLaunchView() === 'home');
  const elsewhere = useMemo(
    () => dueElsewhere(context.otherWorkspaces, today),
    [context.otherWorkspaces, today],
  );
  const [dropping, setDropping] = useState(false);
  const importToUnfiled = context.importToUnfiled;

  // Pasting with nothing focused keeps what was pasted in the Unfiled drawer.
  useEffect(() => {
    if (!actions) return;
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || !event.clipboardData) return;
      const files = [...event.clipboardData.files];
      if (files.length > 0 && importToUnfiled) {
        event.preventDefault();
        void importToUnfiled(files);
        return;
      }
      const text = event.clipboardData.getData('text/plain');
      if (text.trim()) {
        event.preventDefault();
        void actions.saveNote(text);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [actions, importToUnfiled]);

  return (
    <PageFrame
      dropping={dropping}
      onDragOver={
        importToUnfiled
          ? (event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setDropping(true);
            }
          : undefined
      }
      onDragLeave={() => setDropping(false)}
      onDrop={
        importToUnfiled
          ? (event) => {
              setDropping(false);
              const files = [...event.dataTransfer.files];
              if (files.length === 0) return;
              event.preventDefault();
              void importToUnfiled(files);
            }
          : undefined
      }
      eyebrow={longDate(today)}
      title="Home"
      actions={context.voiceNotes ? <NewVoiceNoteButton context={context} /> : undefined}
      singlePane={context.singlePane}
      onShowFiles={context.onShowFiles}
    >
      {context.workspaceSearch && (
        <HomeSearch
          search={context.workspaceSearch}
          results={context.searchResults}
          placeholder={
            context.otherWorkspaces.length > 0 ? 'Search all workspaces' : 'Search your documents'
          }
        />
      )}
      {context.startWork && (
        <>
          {recent[0] && (
            <button
              type="button"
              className="db-home-resume"
              onClick={() => context.openDocument('/' + recent[0]!.path)}
            >
              Continue <DocumentName path={recent[0].path} title={recent[0].title} />
            </button>
          )}
          <JobStarters compact={!!recent.length} {...context.startWork} />
        </>
      )}
      {context.phoneInbox && <PhoneInboxOffer offer={context.phoneInbox} />}

      {/* Shown only when something is due: an empty Today is noise on Home. */}
      {dueNow.length > 0 && (
        <PageSection
          title="Today"
          count={dueNow.length}
          action={
            <button
              type="button"
              className="db-page-link"
              onClick={() => context.openRoute({ kind: 'tasks' })}
            >
              All tasks
            </button>
          }
        >
          <ul className="db-task-list">
            {dueNow.slice(0, TODAY_LIMIT).map((item) => (
              <TaskRow
                key={item.path}
                item={item}
                today={today}
                showWhere
                onToggle={toggle}
                onOpen={open}
              />
            ))}
          </ul>
          {dueNow.length > TODAY_LIMIT && (
            <button
              type="button"
              className="db-page-link"
              onClick={() => context.openRoute({ kind: 'tasks' })}
            >
              {dueNow.length - TODAY_LIMIT} more
            </button>
          )}
        </PageSection>
      )}

      {soon.length > 0 && (
        <PageSection title="This week" count={soon.length}>
          <ul className="db-task-list">
            {soon.slice(0, SOON_LIMIT).map((item) => (
              <TaskRow
                key={item.path}
                item={item}
                today={today}
                showWhere
                onToggle={toggle}
                onOpen={open}
              />
            ))}
          </ul>
        </PageSection>
      )}

      {(tasksFolder || journal || unfiled) && (
        <div className="db-home-tiles">
          {tasksFolder && (
            <button
              type="button"
              className="db-home-tile"
              onClick={() => context.openRoute({ kind: 'tasks' })}
            >
              <span className="db-home-tile-title">Tasks</span>
              <span className="db-home-tile-text">
                {openCount === 1 ? '1 open' : `${openCount} open`}
                {dueNow.length > 0 ? `, ${dueNow.length} due now` : ''}
              </span>
            </button>
          )}
          {journal && (
            <button
              type="button"
              className="db-home-tile"
              onClick={() =>
                todaysEntry
                  ? context.openDocument(`/${todaysEntry}`)
                  : void actions?.openJournalDay(`/${journal.path}`, today)
              }
              disabled={!todaysEntry && !actions}
            >
              <span className="db-home-tile-title">Journal</span>
              <span className="db-home-tile-text">
                {todaysEntry ? "Open today's entry" : "Write today's entry"}
              </span>
            </button>
          )}
          {unfiled && (
            <button
              type="button"
              className="db-home-tile"
              onClick={() => context.openFolder(`/${unfiled.path}`)}
            >
              <span className="db-home-tile-title">Unfiled</span>
              <span className="db-home-tile-text">
                {unfiledCount === 0
                  ? 'Nothing waiting'
                  : unfiledCount === 1
                    ? '1 waiting to be filed'
                    : `${unfiledCount} waiting to be filed`}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Every workspace on the device, the open one first. Its due tasks are
          in Today above, so its card lists only what was edited there. It is
          marked current only beside others: alone, there is nothing to tell
          it from. */}
      {elsewhere.length > 0 && (
        <PageSection title="Workspaces">
          <ul className="db-home-workspaces">
            <li
              className="db-home-elsewhere"
              aria-current={elsewhere.length > 0 ? 'true' : undefined}
            >
              <h3 className="db-home-elsewhere-title">
                <span className="db-home-elsewhere-name">{context.workspaceName}</span>
                {elsewhere.length > 0 && (
                  <span className="db-home-elsewhere-current">(current)</span>
                )}
              </h3>
              {editedHere.length > 0 ? (
                <RecentlyEdited
                  name={context.workspaceName}
                  documents={editedHere}
                  onOpen={(path) => context.openDocument(`/${path}`)}
                />
              ) : (
                !context.listing && (
                  <p className="db-home-elsewhere-empty">Nothing edited here yet.</p>
                )
              )}
            </li>
            {elsewhere.map(({ summary, due }) => (
              <li key={summary.workspaceId} className="db-home-elsewhere">
                <h3 className="db-home-elsewhere-title">
                  <button
                    type="button"
                    className="db-home-elsewhere-open"
                    aria-label={`Open ${summary.name}`}
                    onClick={() => context.openWorkspace(summary.workspaceId)}
                  >
                    {summary.name}
                  </button>
                  <span className="db-page-count db-home-elsewhere-state">
                    {readState(summary, Date.now())}
                  </span>
                  {summary.problem && !summary.refreshing && context.readWorkspaceAgain && (
                    <button
                      type="button"
                      className="db-page-link"
                      aria-label={
                        summary.problem === 'needs-permission'
                          ? `Allow access to ${summary.name}`
                          : `Read ${summary.name} again`
                      }
                      onClick={() => context.readWorkspaceAgain?.(summary.workspaceId)}
                    >
                      {summary.problem === 'needs-permission' ? 'Allow access' : 'Try again'}
                    </button>
                  )}
                </h3>
                {due.length > 0 && (
                  <ul className="db-task-list">
                    {due.slice(0, TODAY_LIMIT).map((item) => (
                      <TaskRow
                        key={item.path}
                        item={item}
                        today={today}
                        // The card already names the workspace: say only the folder.
                        showWhere
                        onToggle={context.toggleInWorkspace ?? null}
                        onOpen={() => context.openInWorkspace(summary.workspaceId, item.path)}
                      />
                    ))}
                  </ul>
                )}
                {summary.digest?.recent && summary.digest.recent.length > 0 && (
                  <RecentlyEdited
                    name={summary.name}
                    documents={summary.digest.recent}
                    onOpen={(path) => context.openInWorkspace(summary.workspaceId, path)}
                  />
                )}
                {summary.digest?.recent?.length === 0 && due.length === 0 && (
                  <p className="db-home-elsewhere-empty">Nothing edited here yet.</p>
                )}
              </li>
            ))}
          </ul>
        </PageSection>
      )}

      {recent.length > 1 && (
        <PageSection title="Recent documents">
          <ul className="db-home-recent">
            {recent.slice(1).map((document) => (
              <li key={document.path}>
                <button
                  type="button"
                  className="db-task-title db-home-document"
                  title={document.title}
                  onClick={() => context.openDocument(`/${document.path}`)}
                >
                  <DocumentName path={document.path} title={document.title} />
                </button>
              </li>
            ))}
          </ul>
        </PageSection>
      )}
      <label className="db-home-launch">
        <input
          type="checkbox"
          checked={openHomeAtLaunch}
          onChange={(event) => {
            setOpenHomeAtLaunch(event.target.checked);
            saveLaunchView(event.target.checked ? 'home' : 'last-document');
          }}
        />
        Show Home when DocBlocks opens
      </label>
      {context.reminders && <RemindersControl reminders={context.reminders} />}
      {importToUnfiled && (
        <p className="db-page-empty">
          Drop files here, or paste with nothing selected, to keep them in Unfiled.
        </p>
      )}
      <HomeModules modules={modules} />
    </PageFrame>
  );
}
