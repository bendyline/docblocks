/**
 * What the assistant writes through. The app's page actions
 * (`createPageActions` in `packages/react/src/Home`) satisfy this; a test or
 * another host can pass anything with the same methods. Defined here rather
 * than imported so the pipelines stay free of the app's product code.
 */

import type { DueValue } from '@bendyline/docblocks/properties';

/** A task described field by field, as Ask proposes one. */
export interface DescribedTask {
  readonly linkedDocument?: string;
  readonly title: string;
  readonly due?: DueValue;
  readonly category?: string;
  readonly notes?: string;
}

export interface PageWrites {
  /**
   * Change an existing document, keeping a version of it first where the host
   * keeps versions. `doing` completes "Couldn't …" when it fails. Null when
   * nothing was written.
   */
  editDocument(
    path: string,
    change: (source: string) => string | Promise<string>,
    doing: string,
  ): Promise<{ readonly versionKept: boolean } | null>;
  /**
   * Save text as a note, named `title` when given, in `folder` or else the
   * Unfiled drawer. A taken name gets a number: nothing is replaced. Resolves
   * the note's path, or null when nothing was saved.
   */
  saveNote(
    text: string,
    title?: string,
    attachments?: undefined,
    folder?: string,
  ): Promise<string | null>;
  /**
   * Move a document (with what belongs to it) into `folder`. Resolves with
   * where it landed, or null when it did not move.
   */
  fileTo(path: string, folder: string): Promise<string | null>;
  /** Add a task to the default tasks folder. Resolves its path. */
  addDescribedTask(task: DescribedTask): Promise<string | null>;
  /** Add a timestamped line to today's journal entry. */
  appendToJournal(text: string): Promise<boolean>;
}
