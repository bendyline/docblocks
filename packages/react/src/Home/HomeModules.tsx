/**
 * Home's Modules: optional parts of DocBlocks the person has not added yet,
 * as cards of one size. A card leaves the list once its module is added. The
 * section opens and closes as a whole, and a closed one is remembered on this
 * device.
 */

import { useId, useState, type ReactNode } from 'react';
import type { FolderKind } from '@bendyline/docblocks/folders';
import {
  AiIcon,
  DictateIcon,
  DisclosureIcon,
  JournalIcon,
  NarrationIcon,
  QuickJotIcon,
  TasksIcon,
  UnfiledIcon,
  VoiceNoteIcon,
} from '../icons.js';
import { loadHomeModulesCollapsed, saveHomeModulesCollapsed } from '../preferences/home-modules.js';

/** Ask sets up its chats folder itself, on the first answer, so it is no module. */
export type HomeModuleId =
  | Exclude<FolderKind, 'chats'>
  | 'ai'
  | 'dictation'
  | 'narration'
  | 'quick-jot'
  | 'voice-notes';

export interface HomeModule {
  readonly id: HomeModuleId;
  /** Add the module: set up its folder, or turn the feature on. */
  readonly onAdd: () => void;
}

const MODULE_CARDS: Record<
  HomeModuleId,
  { title: string; text: string; action: string; icon: () => ReactNode }
> = {
  tasks: {
    title: 'Tasks',
    text: 'Each task is a note in a folder, with a due date. Finished tasks move to Done.',
    action: 'Add a tasks folder',
    icon: TasksIcon,
  },
  journal: {
    title: 'Journal',
    text: 'One note for each day, filed by year, with the tasks you finished beside it.',
    action: 'Start a journal',
    icon: JournalIcon,
  },
  unfiled: {
    title: 'Unfiled drawer',
    text: 'Notes from Quick Jot and things you drop here wait in one place until you file them.',
    action: 'Add your Unfiled drawer',
    icon: UnfiledIcon,
  },
  ai: {
    title: 'AI',
    text: 'Review and rewrite documents, draft slides and pictures, and ask questions of your notes.',
    action: 'Turn on AI',
    icon: AiIcon,
  },
  dictation: {
    title: 'Dictation',
    text: 'Speak instead of typing, in documents and Quick Jot. Your voice never leaves this device.',
    action: 'Set up dictation',
    icon: DictateIcon,
  },
  narration: {
    title: 'Narration',
    text: 'Have documents read aloud, and narrate slides, with a voice that runs on this device.',
    action: 'Set up narration',
    icon: NarrationIcon,
  },
  'quick-jot': {
    title: 'Quick Jot',
    text: 'A box below your files for jotting a note, a task or a journal line without leaving the document you are in.',
    action: 'Show Quick Jot',
    icon: QuickJotIcon,
  },
  'voice-notes': {
    title: 'Voice notes',
    text: 'Talk instead of typing. Each recording becomes a note in Unfiled that you can transcribe, tidy and play back from any word.',
    action: 'Record a voice note',
    icon: VoiceNoteIcon,
  },
};

const MODULE_ORDER: readonly HomeModuleId[] = [
  'tasks',
  'journal',
  'unfiled',
  'ai',
  'dictation',
  'narration',
  'quick-jot',
  'voice-notes',
];

export function HomeModules({ modules }: { modules: readonly HomeModule[] }) {
  const [collapsed, setCollapsed] = useState(loadHomeModulesCollapsed);
  const bodyId = useId();
  if (modules.length === 0) return null;

  const toggle = () => {
    setCollapsed(!collapsed);
    saveHomeModulesCollapsed(!collapsed);
  };
  const ordered = [...modules].sort(
    (left, right) => MODULE_ORDER.indexOf(left.id) - MODULE_ORDER.indexOf(right.id),
  );

  return (
    <section className="db-page-section" aria-label="Modules">
      <h2 className="db-page-section-title">
        <button
          type="button"
          className="db-home-modules-toggle"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <span className="db-home-modules-chevron" aria-hidden="true">
            <DisclosureIcon />
          </span>
          <span>Modules</span>
          {/* Says how many wait while the section is closed. */}
          <span className="db-page-count">{ordered.length}</span>
        </button>
      </h2>
      <div id={bodyId} className="db-home-modules-body" hidden={collapsed}>
        <p className="db-home-modules-hint">Optional parts of DocBlocks.</p>
        <ul className="db-home-modules">
          {ordered.map((module) => {
            const card = MODULE_CARDS[module.id];
            const Icon = card.icon;
            return (
              <li key={module.id} className="db-home-module">
                <h3 className="db-home-module-heading">
                  <span className="db-home-module-icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <span className="db-home-module-title">{card.title}</span>
                </h3>
                <div className="db-home-module-body">
                  <p className="db-home-module-text">{card.text}</p>
                  <button type="button" className="db-page-secondary" onClick={module.onAdd}>
                    {card.action}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
