import type { LocalDate } from '@bendyline/docblocks/properties';
import type { WorkspaceIndex } from '@bendyline/docblocks/workspace-index';
import type { FolderChoice, WorkspaceFolderSource } from '../FolderPicker/folder-tree.js';
import type { ReminderPreferences } from '../preferences/reminders.js';
import type { TaskItem } from '../Tasks/task-model.js';
import type { SaveVoiceNote } from '../VoiceNotes/voice-note-session.js';
import type { SearchTextStore } from '../WorkspaceSearch/search-text-store.js';
import type { PageActions } from './page-actions.js';
import type { WorkspaceSummary } from './useHomeDigests.js';
import type { ShellRoute } from './shell-routes.js';

/**
 * App features that are off, which Home offers as modules. Each is present
 * only while its feature is off and could be turned on here, and turns it on
 * (or opens the Settings section that does).
 */
export interface FeatureOffers {
  readonly ai?: () => void;
  readonly dictation?: () => void;
  readonly narration?: () => void;
  readonly quickJot?: () => void;
  /** Record a first voice note: offered until this device has recorded one. */
  readonly voiceNotes?: () => void;
}

/** What the voice note recorder needs from the shell. */
export interface VoiceNotesContext {
  /** Save a finished recording as a note in the Unfiled drawer and open it. */
  readonly save: SaveVoiceNote;
  /** Whether this device can transcribe a note once it is saved. */
  readonly transcription: 'ready' | 'needs-setup' | 'elsewhere';
  /** Ask before throwing a recording away. */
  readonly confirm: (message: string) => Promise<boolean>;
}

/** What the shell hands every page: the active workspace, its index, and how to act. */
export interface ShellPageContext {
  readonly startWork?: import('../components/JobStarters.js').StartWork;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly index: WorkspaceIndex | null;
  /** Advances whenever the index publishes; pages recompute on it. */
  readonly generation: number;
  /** The workspace has not been listed yet, so absent things may simply be unseen. */
  readonly listing: boolean;
  readonly today: LocalDate;
  /** Null for a workspace that cannot be changed from here. */
  readonly actions: PageActions | null;
  /** One pane at a time (phones): pages show a way back to the files. */
  readonly singlePane: boolean;
  readonly onShowFiles: () => void;
  readonly openDocument: (path: string) => void;
  readonly openFolder: (path: string) => void;
  readonly openRoute: (route: ShellRoute) => void;
  /** The person's other workspaces, as their last digests describe them. */
  readonly otherWorkspaces: readonly WorkspaceSummary[];
  /** Open another workspace at its own Home. Reports its own outcome. */
  readonly openWorkspace: (workspaceId: string) => void;
  /**
   * Read another workspace again now, from a click, after its last read
   * failed: a browser folder asks for access first. Reports its own outcome.
   */
  readonly readWorkspaceAgain?: (workspaceId: string) => void;
  /** Open a document in another workspace. */
  readonly openInWorkspace: (workspaceId: string, path: string) => void;
  /**
   * Finish, or reopen, a task in another workspace, from its digest's row.
   * Absent where other workspaces cannot be changed from here. Reports its
   * own outcome.
   */
  readonly toggleInWorkspace?: (item: TaskItem) => Promise<void>;
  /**
   * Home's search box, which shares the sidebar search pane's query. Absent
   * where the workspace cannot be searched.
   */
  readonly searchResults?: import('react').ReactNode;
  readonly workspaceSearch?: {
    /** The query, as both fields show it. */
    readonly store: SearchTextStore;
    /** Home searches inline using the same index as the sidebar. */
    readonly input: (text: string) => void;
    /** Open the advanced search controls. */
    readonly submit: () => void;
  };
  /**
   * The workspaces on this device and their folders, the open one first, for
   * choosing where something goes.
   */
  readonly folderSource?: WorkspaceFolderSource;
  /**
   * Move a document of the open workspace, with its companion folder, into a
   * folder of another workspace. Absent where other workspaces cannot be
   * changed from here. Reports its own outcome.
   */
  readonly fileInWorkspace?: (path: string, choice: FolderChoice) => Promise<void>;
  /**
   * Documents shared to this phone earlier that wait in its Inbox, offered
   * for the open workspace's Unfiled drawer. Absent when there are none, or
   * none not already offered.
   */
  readonly phoneInbox?: {
    readonly count: number;
    /** The drawer's folder name. */
    readonly drawerName: string;
    /** Move them into the drawer; reports its own outcome. */
    readonly fileAll: () => Promise<void>;
    /** Leave them in the Inbox; they are not offered again. */
    readonly decline: () => void;
  };
  /** Bring dropped or pasted files into the Unfiled drawer; absent where that cannot work. */
  readonly importToUnfiled?: (files: readonly File[]) => Promise<void>;
  /** Features Home offers to turn on; absent where none can be. */
  readonly featureOffers?: FeatureOffers;
  /** Voice notes; absent where this workspace or device cannot record them. */
  readonly voiceNotes?: VoiceNotesContext;
  /** Reminders when tasks come due; null where this device cannot show them. */
  readonly reminders: {
    readonly preferences: ReminderPreferences;
    /** Resolves a plain-language problem when the change could not be made, else null. */
    readonly change: (next: ReminderPreferences) => Promise<string | null>;
  } | null;
}
