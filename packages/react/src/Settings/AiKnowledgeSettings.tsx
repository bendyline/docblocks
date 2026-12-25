import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AiKnowledgeAPI } from '@bendyline/docblocks/host';
import {
  KnowledgeCatalogs,
  type KnowledgeDialogProps,
  type KnowledgeLabels,
} from '@bendyline/gezel-app-kit/react';
import { Dialog } from '../components/Dialog.js';

/** DocBlocks' wording where the kit's names no task. */
const DOCBLOCKS_KNOWLEDGE_LABELS: Partial<KnowledgeLabels> = {
  intro:
    'Add reference material for AI writing, review, and chat. Relevant passages from enabled catalogs are included in each request.',
  binEmpty:
    'No catalogs downloaded yet. Add a catalog to give AI writing, review, and chat reference material.',
  dialogIntro:
    'Catalogs come from the connected AI service. Once one is downloaded, relevant passages from it are included in AI writing, review, and chat. The first catalog you add also downloads a small model that finds those passages.',
};

/**
 * The add dialog in DocBlocks' own Dialog, so it joins the shared stack that
 * keeps Escape and Tab with the top dialog. It opens over Settings, so it
 * portals onto <body> like the other stacked dialogs.
 */
// The kit's nodes are cast: linked from a checkout, its types read that checkout's React.
function KnowledgeDialog({
  title,
  onClose,
  initialFocusRef,
  footer,
  children,
}: KnowledgeDialogProps) {
  const dialog = (
    <Dialog
      title={title}
      size="wide"
      onClose={onClose}
      initialFocusRef={initialFocusRef}
      className="db-knowledge-add-dialog"
      bodyClassName="db-knowledge-add-body"
      footer={footer as ReactNode}
    >
      {children as ReactNode}
    </Dialog>
  );
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

export function AiKnowledgeSettings({ knowledge }: { knowledge: AiKnowledgeAPI }) {
  return (
    <KnowledgeCatalogs
      knowledge={knowledge}
      labels={DOCBLOCKS_KNOWLEDGE_LABELS}
      renderDialog={KnowledgeDialog}
    />
  );
}
