/**
 * PasteDocumentDialog — one place to hand DocBlocks something you already
 * have: paste text, drag text or files in, or choose a file. Pasting into a
 * field works on every surface without asking for clipboard permission.
 *
 * Direct paste on Welcome still creates a document immediately.
 */

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.js';
import { IMPORT_ACCEPT } from './import-file-types.js';
import { isApplePlatform } from './keyboard-shortcuts.js';
import { contentFromDataTransfer, type PastedContent } from './pasted-document.js';

export interface PasteDocumentDialogProps {
  /** The dialog's heading. */
  title: string;
  /** Said first, e.g. why the clipboard could not be read directly. */
  notice?: string | null;
  /** Text that was pasted, dragged in or typed. */
  onContent: (content: PastedContent) => boolean | Promise<boolean>;
  /** Files that were dropped, pasted or chosen. */
  onFiles: (files: File[]) => boolean | Promise<boolean>;
  onClose: () => void;
}

function draggedFiles(data: DataTransfer | null): File[] {
  return data ? Array.from(data.files) : [];
}

function carriesSomething(data: DataTransfer | null): boolean {
  if (!data) return false;
  const types = Array.from(data.types);
  return types.includes('Files') || types.includes('text/plain') || types.includes('text/html');
}

export function PasteDocumentDialog({
  title,
  notice,
  onContent,
  onFiles,
  onClose,
}: PasteDocumentDialogProps) {
  const [typed, setTyped] = useState('');
  const [dragging, setDragging] = useState(false);
  const targetRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Nested children fire dragleave as the pointer crosses them.
  const dragDepth = useRef(0);
  const introId = useId();
  // A phone pastes from its own menu; the shortcut means nothing there.
  const hasKeyboard = globalThis.matchMedia?.('(any-pointer: fine)').matches ?? true;
  const placeholder = hasKeyboard
    ? `Paste here (${isApplePlatform() ? '⌘V' : 'Ctrl+V'})`
    : 'Paste here';

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const working = useRef(false);
  const run = async (action: () => boolean | Promise<boolean>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem('');
    try {
      if ((await action()) === false) setProblem('Could not save. Your text is still here.');
    } catch {
      setProblem('Could not save. Check the destination and try again.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const filesChosen = (files: File[]) => {
    if (!files.length) return;
    if (typed) {
      setProblem('Create your document before opening a file to keep the text here.');
      return;
    }
    void run(() => onFiles(files));
  };
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current !== null) targetRef.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [typed]);
  const original = useRef<PastedContent | null>(null);
  const takeTransfer = (data: DataTransfer | null): boolean => {
    const files = draggedFiles(data);
    if (files.length) {
      filesChosen(files);
      return true;
    }
    const content = contentFromDataTransfer(data);
    const field = targetRef.current;
    if (!content || !field || busy) return false;
    // Retain a complete rich paste until someone edits the field.
    if (!content.text) {
      if (typed) setProblem('Paste as plain text to add to this draft.');
      else void run(() => onContent(content));
      return true;
    }
    original.current = !typed ? content : null;
    const next =
      field.value.slice(0, field.selectionStart) +
      content.text +
      field.value.slice(field.selectionEnd);
    caret.current = field.selectionStart + content.text.length;
    if (next === typed) field.setSelectionRange(caret.current, caret.current);
    setTyped(next);
    setProblem('');
    field.focus();
    return true;
  };
  const create = () => {
    if (typed.trim()) void run(() => onContent(original.current ?? { text: typed }));
  };

  return (
    <Dialog
      title={title}
      size="wide"
      onClose={() => {
        if (!busy) onClose();
      }}
      initialFocusRef={targetRef}
      // A stray click outside must not throw away what was typed.
      closeOnBackdrop={false}
      bodyClassName="db-paste-document-body"
      footer={
        <>
          <button type="button" className="db-git-secondary-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="db-git-primary-btn"
            disabled={busy || !typed.trim()}
            onClick={create}
          >
            Create document
          </button>
        </>
      }
    >
      <div
        className={`db-paste-document${dragging ? ' db-paste-document--dragging' : ''}`}
        onDragEnter={(event) => {
          if (!carriesSomething(event.dataTransfer)) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(event) => {
          if (!carriesSomething(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(event) => {
          dragDepth.current = 0;
          setDragging(false);
          if (!carriesSomething(event.dataTransfer)) return;
          event.preventDefault();
          takeTransfer(event.dataTransfer);
        }}
      >
        {notice && <p className="db-paste-document-notice">{notice}</p>}
        <p id={introId}>
          Type or paste your notes here. You can also open a Word, PDF or PowerPoint file.
        </p>
        <textarea
          ref={targetRef}
          className="db-paste-document-target"
          aria-describedby={introId}
          aria-label="Text for the new document"
          placeholder={placeholder}
          rows={6}
          value={typed}
          readOnly={busy}
          onChange={(event) => {
            original.current = null;
            setTyped(event.target.value);
            setProblem('');
          }}
          onPaste={(event) => {
            if (takeTransfer(event.clipboardData)) event.preventDefault();
          }}
        />
        {problem && <p role="alert">{problem}</p>}
        <div className="db-paste-document-files">
          <span>or</span>
          <button
            type="button"
            className="db-git-secondary-btn"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            Choose a file…
          </button>
          <input
            ref={fileInputRef}
            type="file"
            hidden
            multiple
            accept={IMPORT_ACCEPT}
            aria-label="Choose a file to open"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              filesChosen(files);
            }}
          />
        </div>
      </div>
    </Dialog>
  );
}
