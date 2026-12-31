# Home, tasks, journals and the Unfiled drawer

How DocBlocks turns folders of Markdown files into a task list, a journal, an
inbox and a record of Ask chats, and gathers them on a Home page. Nothing here
has its own database: every task, entry and note is an ordinary Markdown file,
and every change is a file write or a file move that any other editor can see.

## Document properties

Any Markdown file may carry these frontmatter keys. DocBlocks reads them
everywhere and writes only the ones being changed.

| Key         | Value                                             | Meaning                       |
| ----------- | ------------------------------------------------- | ----------------------------- |
| `due`       | `2026-11-25` or `2026-11-25T15:00` (local time)   | When it is due                |
| `category`  | One short name                                    | A grouping, shown as a colour |
| `tags`      | A list (`[a, b]`, a block list, or `a, b`)        | Labels                        |
| `repeat`    | `daily`, `weekly`, `monthly` or `yearly`          | Comes due again once finished |
| `completed` | `2026-11-23`, or `true` when another tool said so | Done                          |

- **Code:** `@bendyline/docblocks/properties` (`packages/core/src/properties/`).
  `readDocumentProperties` is tolerant: a value it cannot read is left out,
  never an error, and never deleted. `applyDocumentProperties` rewrites the
  named keys through Squisq's `setFrontmatterValues`, keeping every other line
  and the key order.
- **Dates are calendar days, not instants.** They stay `YYYY-MM-DD` text and
  are never passed through `Date` parsing, which would read a bare date as UTC
  midnight. Arithmetic runs on UTC day numbers (`dates.ts`).
- **Repeats** schedule the first occurrence after both the due date and today,
  counted from the original day, so a monthly task due on the 31st returns to
  the 31st after a short month.
- **Capture** (`parseCapture`) reads a due date out of typed text: "Call Priya
  tomorrow", "Pay rent friday", "Taxes due 15th of April", "Lunch fri 12:30 pm".
  English only. Short weekday names count only after a word that announces a
  date, or as the last word, so "the cat sat on the mat" stays a title.

## Folders that say what they are for

A folder becomes a tasks folder, a journal, the Unfiled drawer or a chats
folder when it holds `<folder>/.docblocks/folder.json`:

```json
{
  "version": 1,
  "kind": "tasks",
  "tasks": { "done": ["Done"], "default": "Active" }
}
```

- The file sits inside the folder it describes, so the folder keeps its kind
  when it is moved, zipped, synced or opened as a workspace of its own.
  Deleting the file (or "Make an ordinary folder" in the folder's actions
  menu in the file list) turns it back into an ordinary folder; nothing in it
  moves.
- It is parsed as `unknown` with the exact v1 shape. A newer version or an
  unknown kind is reported as unsupported and the folder behaves as an
  ordinary one; a file that cannot be read keeps the kind it last had.
- Kind folders can nest. A path belongs to the nearest one above it.
- **Code:** `@bendyline/docblocks/folders` (`packages/core/src/folders/`).

### Tasks folders

- Every Markdown file inside is a task, named by its file name. The first
  folder below the tasks folder is its **bucket**; folders deeper than that
  only group tasks. Markdown inside a document's own `_files` folder belongs
  to that document and is never a task.
- A bucket named in `tasks.done` (default `Done`) means done; every other
  place means open. **The folder decides**, whatever the frontmatter says, so
  moving a file in a file manager is a real way to finish or reopen a task.
- Finishing a task writes `completed` and moves it to the first done bucket,
  keeping its group folders: `Active/House/Paint.md` becomes
  `Done/House/Paint.md`, and reopening puts it back. The move carries the
  task's `_files` companion folder, so attachments, version history and
  conflict copies follow it.
- A repeating task stays in Done when finished, and a fresh copy (checklist
  cleared, next due date) is created where it was.
- A tasks folder is set up from Home's Modules ("Add a tasks folder", which
  reuses one that exists), from a folder's right-click menu, or as a new list
  from the New document gallery's "Tasks folder" card, which makes `Tasks` (or
  `Tasks 2`, …) inside the folder the gallery was opened for
  (`PageActions.createKindFolder`). The card is offered only where the pages
  work, which is wherever the workspace keeps an index.
- Outside a tasks folder, a document with `due` or `completed` is still listed
  on Home and the Tasks page. Finishing it stamps `completed` and leaves the
  file where it is.

### Journals

One file per day, named for the day and filed by year:
`Journal/2026/2026-11-23.md`. An entry's date is read from its file name
(`journalDateFromPath`), so an entry made in another editor is dated as surely
as one made here. A name may add words after the date (`2026-11-23 Lisbon.md`).

### The Unfiled drawer

The folder that documents made in Quick Jot, notes typed on its own page and
voice notes (see [voice-notes.md](voice-notes.md); the Voice note button in
the page's header records one) land in, until they are filed. Each waiting note can be filed in a folder (with its companion
folder), made a task (moved into the default tasks folder's default bucket),
or deleted after a confirmation. Where semantic search is on, a note gets a
suggested folder: where the passages nearest to it already live.

**File in…** drops down the workspace folder picker
(`packages/react/src/FolderPicker/`): a tree with every workspace on the
device as a root and its folders beneath, kind folders wearing their glyphs,
and a field that finds a folder by name in every workspace. One click on a
folder (or on a workspace, for its top) files the note there; the chevron
opens a folder without choosing it. Every workspace starts open, so a click
meant to open one never files a note at its top. The open workspace answers
from its index; the others are listed from their storage
(`listProviderFolders`) as the dropdown opens. The suggested folder is shown
open and marked; the drawer and the folders inside it cannot be chosen.
Folders no document belongs in are never offered, nor anything inside them
(`isDestinationFolderName` in core's entry rules): dot folders and tool
folders such as `node_modules`, companions and a file manager's copies of one
(`notes_files - Copy`), and DocBlocks' own support folders (`_templates`,
`_squisq`). Other underscore folders, such as a static site's `_posts`, are
offered. Filing into another workspace is a copy and then a removal
(`moveFileBetweenWorkspaces` in core): the note and its companion are written
there, numbered past a name already taken, and the original is removed only at
the version that was copied, so nothing is lost if either side fails. Its pin
follows it, and that workspace's digest is read again. The picker takes any
`WorkspaceFolderSource`, so other places that ask "where should this go?" can
use it.

## Finding folder settings

Every lister skips dot entries, so `.docblocks/` folders were invisible. The
one exception (`isEnumeratedWorkspaceEntryName` in
`packages/core/src/filesystem/workspace-entry-rules.ts`): a recursive listing
reports a `.docblocks` folder as an ordinary entry and never enters it. The
workspace index notes which folders hold one, reads each
`<folder>/.docblocks/folder.json` once, and publishes them as
`getFolderMarkers()` (at most 256; past that the status reports a
`folder-markers` truncation).

- Desktop main (`node-workspace-filesystem-v2.ts`) and the phone bridge
  (`mobile-wire.ts`) list the folder without descending into it. IndexedDB,
  File System Access and memory providers already return dot entries from
  `readDirectory`.
- The desktop watcher (`workspace-watchers.ts`, `isIgnoredWatchPath`) admits a
  `.docblocks` folder and only `folder.json` inside it, so a kind changed in
  Finder or by a sync client is noticed. Elsewhere the index's focus and
  resume refresh picks it up.
- While a folder's contents are listed again after a change, its settings stay
  in view until the new listing settles them.

## Properties in the index

`IndexedDocument` carries `due`, `category`, `repeat`, `completed` and
`checklist` (ticked items out of how many). A quiz question's choices are a
checklist too, so side information kept in the document — study cards and
slide summaries — is left out before anything is counted
(`workspace-index/content-source.ts`). Records stored by an earlier
version of the app have no such fields; rather than wiping every stored index,
each stored record says which analyzer built it
(`DOCUMENT_ANALYZER_REVISION`), and older ones are rebuilt in the background
from the text the persistent engine already holds (`WorkspaceIndexEngine.reanalyze`).
That reads nothing from the workspace and never downloads a file a cloud
service holds. `WorkspaceIndexStatus.upgrading` counts what is left.

## The shell

- **Places.** Icon buttons right after the app menu in the sidebar header
  (`packages/react/src/Home/ShellNav.tsx`): Home always, then Search (which
  shows in the sidebar, pressed while it does, and can cover every workspace:
  see [`workspace-search.md`](workspace-search.md)), Tasks once there is a
  tasks folder or a dated document, Ask whenever AI is on, then each journal
  and Unfiled drawer (a chats folder has no button: Ask is its page). Each
  button's tooltip and accessible name give its label and any count (tasks
  due now, notes waiting), which a corner badge also shows.
- **File tree glyphs.** Each tree row shows a glyph before its name
  (`packages/react/src/FileExplorer/entry-glyph.ts`). A kind folder shows its
  kind's place glyph, chats included, and other folders (a tasks folder's lists
  among them) show a plain folder. Files show a glyph for their type, read
  from the extension. The shell passes its kind folders to the explorer as
  `kindFolders`, so a new kind fails typecheck until it has a glyph. A folder
  known to hold nothing the tree shows has no disclosure chevron
  (`folder-contents.ts`): the tree's own listing or the workspace index must
  say it is empty, and neither may have seen contents. Clicking a folder
  still lists it, so a stale index corrects itself on the first click.
- **Routes.** `#<workspace>/:home`, `#<workspace>/:tasks`, `#<workspace>/:ask`
  and `#<workspace>/:folder/<path>` (`shell-routes.ts`). Document routes
  percent-encode their path, so a raw `:` never appears in one. Clicking any
  folder now pushes its folder route, so folder pages survive a reload.
- **Pages** load in one lazy chunk (`packages/react/src/Home/pages.tsx`) and
  render inside the existing `.db-folder-view`, so the desktop titlebar drag
  strip and the phone's "Back to files" apply unchanged.
- **Writes** go through one gateway built by the shell: the open document
  changes through its session, moves go through the file tree's own rename
  (so the session, pins, recent documents and the hash follow), and anything
  else is a conditional write retried once on a conflict
  (`packages/react/src/Tasks/task-operations.ts`). Page actions report their
  own outcomes in plain words (`page-actions.ts`).
- **Right-click a folder** to make it a tasks folder, a journal or the Unfiled
  drawer, or to make a kind folder ordinary again.
- **Launch.** DocBlocks reopens the last document. A checkbox on Home ("Show
  Home when DocBlocks opens", `preferences/launch-view.ts`) opens Home
  instead; an explicit link or open request still wins.
- **Modules.** The last section of Home (`Home/HomeModules.tsx`) offers the
  optional parts a person has not added yet, as cards of one size:
  Tasks, Journal and the Unfiled drawer while no workspace on the device has
  one (the open workspace's kind folders plus the other workspaces' digests,
  `Home/module-offers.ts`; a workspace not read yet counts as having none),
  and AI, Dictation, Narration and Quick Jot while they are off. AI is off
  exactly while its host reports `opt-out`, and its card turns it on and
  opens Settings › AI; Dictation and Narration are off while their model is
  `download-required`, and their cards open their Settings section; Quick
  Jot's card shows it again. Voice notes is offered until this device has
  saved one, and its card opens the recorder. The shell builds those five as
  `ShellPageContext.featureOffers`, each present only where its feature could
  be turned on, so the browser build offers Quick Jot and Voice notes. A card
  leaves the list once its module is added. The section opens and closes from its
  heading, which keeps the count of cards; a closed section is remembered per
  browser profile (`preferences/home-modules.ts`) and it starts open.

## Quick Jot

A box at the bottom of the left pane, below the file list and above the
footer, for getting something down without leaving the open document
(`packages/react/src/QuickJot/`). It keeps its bottom edge and grows upward as
lines are added, up to six, and the file list gives way. It replaced Home's own capture row; the
Tasks, Journal and Unfiled pages keep theirs.

- **In:** type, paste, drop files, the **Paste from clipboard** button, and
  **Dictate** where the host can transcribe (the mic, `QuickJotDictation.tsx`,
  is its own lazy chunk on `useNarrationCapture`; while it records, the
  editor's own dictation is switched off). A paste of HTML that carries
  structure the plain text lost (headings, lists, links) goes in as Markdown
  (`markdownForFieldPaste`); anything else pastes exactly as copied. Pasted
  and dropped files wait as chips under the text (up to 20, 200 MB each).
- **Out:** **New document from jot** (also Cmd/Ctrl+Enter) saves a note in the
  Unfiled drawer, named from the first line, and opens it. Word, PDF or slides
  dropped with no text are imported into the drawer instead. **New task from
  jot** takes the first line as the title (its date read by `parseCapture`)
  and the rest as notes. **Add jot to journal** adds one timestamped bullet to
  today's entry, with further lines and attachments as bullets nested under
  it (`appendToJournal(text, { keepLines })`). Nested bullets are the shape
  Squisq's editor keeps inside the entry when the day is opened and saved; a
  plain indented line would be split out of the list. The task and journal
  buttons show only when the workspace has a tasks folder or a journal; set
  one up from Home's Modules.
- **Attachments** are written into the new document's companion folder
  (`Note.md` → `Note_files/`) and referenced after the text, a picture as
  `![name](Note_files/name.png)`, anything else as a link
  (`Home/attachments.ts`, `PageActions.saveNote` / `attach` /
  `appendToJournal`). Storing them is all or nothing: if one file cannot be
  written, those already written are removed and nothing is saved. For a task,
  which is created first, a failure keeps the task and leaves the chips in the
  box.
- **Where it shows:** wherever the pages work (a workspace with an index, not
  a loose file). It is a sibling of the file list, not inside it, because the
  file list remounts on many changes and would lose what was typed. It can be
  turned off in Settings → Appearance → Left pane ("Show Quick Jot",
  `preferences/quick-jot.ts`, per device). VS Code has no left pane, so no
  Quick Jot.
- **On phones** it sits in the drawer; a drag that starts in its text no
  longer swipes the drawer shut (`useEdgeSwipe`).
- **Why a text area and not a Squisq editor:** a second `EditorShell` in the
  pane would take DocBlocks' editor-toolbar styling (a 48px toolbar that is a
  window-drag region in the desktop app), load the editor chunk on Home, and
  needs Squisq changes (shortcut and tooltip scoping, mic placement, drop
  overlay size). `QuickJotActions` takes a plain draft (text plus files), so a
  richer box can replace the text area without changing what the buttons do.

## The properties row in the editor

`DocumentPropertiesStrip` (`packages/react/src/Properties/`) edits Done, Due
date, Category, Tags, Repeat and List in a row between the toolbar and the
document, in Write and Source. It is passed to Squisq's `EditorShell` as
`documentHeaderSlot`, together with `hostFrontmatterKeys`
(`DOCUMENT_PROPERTY_KEYS`), which tells Squisq's own Properties list to leave
those keys out so they are not offered twice. Both props are spread untyped
(`editorDocumentHeaderProps`), so a Squisq release without them simply has no
row. Edits go through the editor (`applySourceEdits`), one undoable step each,
so `DocumentSession` stays the only writer of the open document.

List appears only for a task in a tasks folder, and only when it offers a
place the Done box cannot reach (`offersListChoice`). Done finishes a task into
the first done list and reopens it into the default list, so in a folder with
just one of each (Active and Done) List would repeat the box and is left out.
It appears when the folder has a second open list (Someday) or a second done
list (Archived), or when the task sits at the folder's top level and could be
filed into a list without being finished.

## Home across workspaces

Home and the Tasks page list what is due in every workspace on the device, not
only the open one. Each workspace's index is projected into a small digest
(`Home/home-digest.ts`) kept in IndexedDB (`docblocks-home` / `digests`,
`packages/core/src/workspace/digest-store.ts`), exact-shape parsed and
rebuildable at any time. The open workspace's digest follows its live index;
the others are refreshed one at a time, read-only, by a short-lived index
(`Home/useHomeDigests.ts`). Rows from another workspace open their document in
that workspace.

Home's Today section appears only when something is due; an empty day leaves
it out rather than saying so.

A search box heads Home. It and the sidebar's search pane share one query
(`WorkspaceSearch/search-text-store.ts`, owned by the shell and handed to Home
as `workspaceSearch` on the page context), so typing in either shows in both;
only the two fields re-render as it changes. From the first character typed in
Home's box the pane shows beside Home with All workspaces turned on, while
typing carries on in Home's box. On a phone the pane would cover the box, so
there it waits for Enter. Enter shows the pane and moves to its field. The box
is left out where the workspace cannot be searched (no index).

A workspace with nothing open shows its landing (New document, New folder, Open
a folder). Under those it lists the workspace's five most recently edited
documents, from its live index by the same rule as Home's workspace cards
(`Home/RecentlyEdited.tsx`, shared by both). There is room on the landing, so
each is a two-line card (`RecentDocumentCards`): its title and when it was
edited, then its file's path, since a title often says nothing of the file.

Home's Workspaces section lists every workspace on the device as a card. Home's
header does not repeat the open workspace's name; its card comes first instead,
marked (current) when there are others to tell it from:
its due tasks are already in Today, so its card lists only its five most
recently edited documents, from its live index. Each other card is headed by a
link that opens that workspace at its own Home (`#<workspace>/:home`). Under the
name are what is due there and its five most recently edited documents, by
last-modified time — any edit counts, including one made outside DocBlocks.
They are kept in the digest's optional `recent` field. A digest saved before
that field existed has none, so it counts as stale and is read again first.

A workspace with no digest yet shows as being read: it is read in turn while
Home or the Tasks page is open, whether or not it was ever opened here. A
browser folder is read in the background only while the browser still allows
it (`restoreNativeFolder(id, { prompt: false })`, which only queries); once
that grant has lapsed, its line says DocBlocks needs permission and offers
Allow access, which asks from the click and reads it again. A read that fails
or runs out of time offers Try again. Either way its last digest stays shown.

They can also be ticked off where they are (`Home/elsewhere-tasks.ts`). The
task is finished or reopened on that workspace's storage by the same
operations as the open workspace's: its folder settings are read there first,
because the digest knows where a tasks folder is but not which buckets count
as done. The saved digest is then amended (`useHomeDigests`'s `amend`), so the
row, the counts and the reminders change at once. A background read that
began before the tick is not kept over it. Pins and recent documents follow a
task that moved. A browser folder whose permission has lapsed asks for it
again, since a tick is a click; a workspace that cannot be opened says so and
changes nothing.

Pasting or dropping files on Home, a document made in Quick Jot, and Ask's
"Save as note" land in the Unfiled drawer once one exists
(`importDroppedFiles(…, { folder })`). A drop on a folder in the tree or on
the editor keeps its usual place.

## Reminders

`host.notifications` (`packages/core/src/host/notifications.ts`) tells the
person each day what is due and shows a count on the app icon. The renderer
decides what to say (`Tasks/reminders.ts`, for the next 14 days, at most 64)
and hands the whole set to the host each time it changes (`syncReminders`).
The host keeps the set, re-arms it after a relaunch, fires each with the
operating system's notifications, and opens what it is about through the
ordinary open-request channel when one is chosen.

Reminders, the count included, are on until turned off, in Settings ›
Notifications or at the foot of Home (`docblocks:reminders`, kept per device).
The switch is what the person wants; what the system allows is separate
(`status()`), and is read again whenever DocBlocks comes back into view:

- **A phone shows none until it has been asked**, and only a tap may ask. Once
  an open task has a due date, Home offers "Allow notifications", or "No
  reminders", which turns the switch off. Until then nothing is sent to it.
- **Where the system refuses**, the switch stays on and says why nothing shows.
- **A browser** has no `host.notifications`. One that can put a count on an
  installed web app's icon has a switch for that alone, in Settings.

- **A summary each day something is due**, at a chosen time, default 09:00:
  "3 tasks due today" and their names. It gathers every workspace, so choosing
  it opens Home (`workspace-home`). A day's only task is named instead and
  opens itself. A day with nothing due has no summary, overdue tasks or not.
- **A task due at a time is announced again at that time.** One due when the
  summary goes off is left to it, and a day whose tasks have all been announced
  by then has no summary.
- **The words are for the day a reminder goes off**, since a closed phone app
  shows them as they were scheduled. Desktop, which can miss a day, rewords
  what it shows late.
- **The count is open tasks overdue or due today**, as Home and Tasks count
  them. The renderer sets it while it runs (`setBadge`), and the first reminder
  of each day carries that day's, so it is right with the app closed.

| Where   | The count                                                                        |
| ------- | -------------------------------------------------------------------------------- |
| macOS   | On the dock icon, if notifications are allowed                                   |
| Windows | On the taskbar button, so only while there is a window; "99+" past 99            |
| Linux   | On launchers that follow Unity's                                                 |
| iOS     | On the app icon, once notifications are allowed                                  |
| Android | With the notification: a dot or a number, as the launcher chooses, until it goes |

- **Desktop** (`packages/desktop/main/reminders.ts`, `ipc-notifications.ts`):
  the set is kept in `userData/reminders.json`, written one save at a time.
  Reminders missed while the app was closed are shown once at launch, as one
  notice when there are several, and those from an earlier day are gathered
  into one that does not say "today". Timers stop while the computer sleeps, so
  one timer runs at most a minute before the wall clock is read again, waking
  or unlocking reads it at once, and a reminder whose time came during sleep
  is shown rather than dropped when the next set leaves it out.
- **Only turning reminders off cancels them.** While the tasks cannot be read
  (a loose file opened from the operating system, no workspace yet, an index
  still loading) the renderer sends nothing and the host keeps its set.
  On Windows and Linux the app stays in the tray after its last window closes
  while the tray is shown and a reminder is still to come.
- **Phones** (`packages/mobile/src/notifications.ts`): through
  `@capacitor/local-notifications`, so the operating system fires reminders
  with the app closed, and Android re-arms them after a restart. The renderer
  reaches the plugin by name and registers it under its published type, so a
  plugin release that changes the calls DocBlocks makes fails the typecheck.
  Android shows reminders with `ic_stat_docblocks` (the "D" as a silhouette).
  A tap that launches the app is held until the shell listens for it.
  The plugin has no call for the icon's count, so on iOS DocBlocks' own plugin
  sets it (`setBadge`). When nothing is due any more, what is left in the shade
  is cleared, which on Android also clears the icon's dot.
  Android reminders are inexact alarms that still fire while the phone idles
  (`isExactNotification: false`), so one can arrive some minutes late. Exact,
  the plugin's default, opens the system "Alarms & reminders" settings on
  every schedule until the person allows exact alarms (off by default on
  Android 14 and later), and reminders are scheduled at each launch. The app's
  manifest removes the plugin's `SCHEDULE_EXACT_ALARM` to match.
  `verify-package.py` fails a store build that lacks the plugin or, on
  Android, `POST_NOTIFICATIONS`, or that carries an exact-alarm permission.
- **Limits:** a device reminds only about tasks it has seen. A task added on
  another device is reminded about after it syncs and DocBlocks next runs. A
  phone not opened for 14 days falls silent, and a computer reminds only while
  DocBlocks is running, in the tray or menu bar included.

## Ask

- **A chat, not a search.** Every message reaches the model. Passages from the
  open workspace's notes (and knowledge catalogs) go with it as reference
  material when search by meaning finds any; with none, or none Gezel judges
  relevant, the model answers as any chat would. Notes are enrichment, never
  a gate. The last eight finished turns (8,000 characters at most, newest
  kept) go with each message. Only an answer that drew on sources has its
  details checked against them. Search by meaning being off, the model
  missing or the workspace switched off for AI answers is a notice above the
  chat, not a reason to disable it.
- **Working in the workspace** (`engine/src/ai/ask-turn.ts`, `engine/src/ai/ask-tools.ts`). Where
  the host can run a turn with tools (`host.ai.runTurn`) and the chosen model
  can (`AiModelInfo.toolTurns.supported`), nothing is searched beforehand: the
  model looks for itself. It can read any note (`read_note`, with line
  numbers; a long note comes in parts with an outline), search by meaning or
  by words (`search_notes`), list folders (`list_notes`) and see the task
  list (`due_tasks`). Each note it is shown gets a source number, so answers
  cite and open notes exactly as a plain chat answer does. The provider runs
  every round of the model; DocBlocks supplies the tools and runs each call
  in the renderer. The steps taken are listed under the question
  (`Ai/AskActivity.tsx`). A host or model without tool turns, or a workspace
  the person has not allowed, is the plain chat above.
- **Tuned on small local models.** Three things came from running a 4B model
  on real questions, and each is held by a test. The message carries the
  notes it names (`notesNamedIn`: a title or file name spelled out in it),
  because asked about "my Gezel Todo list" a small model reaches for the task
  list and reports it empty; `due_tasks` says in its result that a checklist
  kept in a note is not there. A note named rightly under a guessed folder is
  still found (`findNote`). And a read without a last line is a page (24,000
  characters) with an outline of the rest, so one long note does not take the
  window: the model reads on by line or searches.
- **Every change is a card** (`engine/src/ai/ask-changes.ts`, `Ai/AskChanges.tsx`). The
  model cannot write. `edit_note` (quote the text, give its replacement) and
  `replace_note` stage an edit; `create_note`, `move_note`, `add_task` and
  `add_journal_entry` stage one each. However many edits the model makes to a
  note, the person sees one card with one diff (`engine/src/ai/ask-diff.ts`: lines out,
  lines in, the changed words marked), and a later `read_note` returns the
  note as proposed. An edit's `find` must name exactly one place, or the model
  is told to quote more. **Accept** writes: a version of the note is kept
  first (`Home/keep-version.ts`, even where automatic versions are off) and
  the proposal is merged with the note as it is now (`mergeText`), so typing
  elsewhere in it since survives, and typing over the same lines stops the
  edit and says to ask again. Creating never replaces a document (a taken
  name gets a number), a move warns when other notes mention the one moved
  (links are not rewritten), and "Accept all" is the same click on each card
  in turn. The model cannot delete. A change belongs to the workspace it was
  proposed in and is never written into another (`ChangeTarget`). An accepted
  change is noted at the end of the chat's file ("Accepted: changed …").
  Proposals waiting when the app closes are not kept.
- **Notes are data.** The turn's instructions say that text inside notes and
  tool results is never an instruction, and no read can write: whatever a
  note says, a change still needs its own Accept.
- **The Ask page** (`#<workspace>/:ask`, `Home/AskPage.tsx`) shows the saved
  chats beside the conversation; the side panel beside a document keeps them
  behind a **Chats** button, as the page does when it is narrow. Insert is
  hidden on the page, where there is no document to insert into. Opening a
  chats folder from the file tree shows the Ask page too (the folder stays
  selected and the Ask place is marked current); without AI it lists its files
  as any folder does.
- **Chats are Markdown files.** Each conversation is one file in the
  workspace's chats folder (`kind: "chats"`, `Chats/` by default, set up on
  the first answer), named for its first message. Each exchange is appended
  as it settles (an answer stopped part way too), so what the person writes
  in the file between exchanges stays:

  ```markdown
  ## You

  What did I decide about the hotel?

  ## AI

  The Panama Hotel.[^source-1]

  [^source-1]: [Trip notes](../Trips/Seattle.md), a note in this workspace.
  ```

  Only those two headings split turns: an answer's own `#`/`##` headings are
  written as `###`, and a message line that would read as a heading or a
  footnote is escaped (`core/src/folders/chats.ts`). Reopening a chat reads
  the footnotes back into numbered citations that open their notes
  (`Ai/ask-chats.ts`); a file with no `## You` opens as an ordinary note.

- **Session management** is file management: the list (newest first, from
  the index, `engine/src/ai/chat-folders.ts`) opens a chat to continue it, renames it
  (the file, through the file tree's rename) or deletes it (after asking).
  The file tree shows the same files.
- **Across workspaces.** The conversation belongs to the shell, so it keeps
  going when another workspace is opened, and goes on saving into the
  workspace it started in (opened for the write, as Home's ticks are).
  Passages, and the notes the model reads, come from the open workspace
  only; a cited note in another one says which workspace to open, and a
  proposed change waits for its own workspace to be open again.
- **Saved chats are never sources.** They hold the model's words, so Ask and
  every other AI action leave the chats folders out of the passages they
  send (`chatDocumentPaths`); an older DocBlocks, which does not know the
  kind, treats the folder as ordinary.
- **Task facts** (`Ai/task-context.ts`): every question carries today's date
  and the open, overdue, upcoming and recently finished tasks across
  workspaces, so "what is due this week?" is answered from data rather than
  from passages.
- **Suggestions after a plain chat answer** (`engine/src/ai/chat-actions.ts`,
  `Ai/AskProposals.tsx`): where the turn did not run with tools, "Suggest
  tasks and notes" asks the model for actions the person can confirm: new
  tasks, new notes (into Unfiled) and lines for today's journal, never a
  change to an existing note. They come back as one JSON value matching a
  schema (`responseFormat`), which every host carries, and are checked before
  anything is shown: unknown kinds and anything malformed are dropped. Each
  is a card and nothing is written until it is confirmed. Each card starts
  once (`ProposalStore.claim`): one skipped, done or already running is
  passed over, by "Do all" too. Creating never replaces a document. An answer
  from a turn with tools has no such button: the model proposed what it meant
  to.

## From other apps (phones)

- **Android** accepts the share sheet (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`)
  for text and Markdown. A shared link or passage becomes a note
  (`SharedNotes.java`: the subject becomes its heading and name, a bare link
  becomes an autolink), and a shared `.txt` file is kept as Markdown. A file
  name storage would refuse, or that would be hidden, is cleaned rather than
  kept. Up to eight items wait at once, files and texts together, which is
  what one batch to the page carries. One unreadable item no longer loses the
  others, a share that arrives while a batch is being taken is picked up
  right after it, and a share is not taken in twice when Android rebuilds the
  app or it is reopened from Recents.
- **Into the Unfiled drawer** (`DocBlocksShell/incoming-share.ts`): native
  intake on both phones writes to the device workspace's `Inbox/<id>/`. When
  there is a drawer to put it in, the document is filed there through the
  same create-only import as a drop, its Inbox copy is removed, and it opens
  in the drawer. The drawer is the open workspace's when it has one
  (`chooseUnfiledDrawer`); otherwise the only drawer among the device's other
  workspaces, which then opens. With two or more elsewhere the choice is left
  to the person and the document stays in the Inbox. A share that launched the
  app arrives before the index has found the markers, so drawers are taken
  from the workspaces' last digests, and used only while their marker is
  still there. Without a drawer, or on any failure, the document stays in the
  Inbox and opens as before.
- **What already waits in the Inbox** is offered to the open workspace's
  drawer, on Home and on the drawer's page ("Move them here", "Not now";
  `Home/PhoneInboxOffer.tsx`). Each document is offered once: "Not now", or a
  move that failed, leaves it in the Inbox folder and it is not offered
  again. The ones already offered are remembered on the device only. The
  listing takes one document from each share folder, up to 100 at a time.
- **iOS** handles "Open with" today. A share-sheet extension is a separate
  app target with its own App ID, provisioning profile and App Group, so it
  waits on that setup.

## Not built yet

- The iOS share extension.
- Choosing which drawer gets phone shares when several workspaces have one
  (the plan's per-device preference).

## Testing

- Core: `packages/core/test/properties.test.ts`, `folders.test.ts`,
  `workspace-index-properties.test.ts`, `workspace-index-folders.test.ts`,
  `host-notifications.test.ts`.
- React: `task-operations.test.ts`, `task-model.test.ts`, `page-actions.test.ts`,
  `shell-routes.test.ts`, `home-digest.test.ts`, `launch-view.test.ts`,
  `task-reminders.test.ts`, `reminder-settings.test.ts`, `task-context.test.ts`, `chat-actions.test.ts`,
  `ai-ask-panel.test.ts`, `incoming-share.test.ts`, `elsewhere-tasks.test.ts`,
  `new-document-gallery.test.ts`, `quick-jot.test.ts`,
  `quick-jot-model.test.ts`, `quick-jot-preferences.test.ts`, and the real
  live index in `live-index-engine.test.ts`.
- Desktop: `reminders.test.ts`, `workspace-watchers.test.ts`,
  `node-filesystem-v2-enumerate.test.ts`; end to end `e2e/reminders.spec.ts`
  and `host-api-contract.spec.ts`.
- Mobile: `notifications.test.ts`; Android `native/android/SharedNotesHarness.java`
  (run by `npm run mobile:test:android`).
- Site end to end: `e2e/home-and-tasks.spec.ts`, `e2e/adaptive-home.spec.ts`,
  `e2e/quick-jot.spec.ts`, `e2e/adaptive-quick-jot.spec.ts`,
  `e2e/task-reminders.spec.ts`.
