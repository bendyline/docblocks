import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { watchUncaughtErrors } from '@bendyline/docblocks/host';
import { App } from './App';

// A packaged app has no console to read: keep uncaught renderer errors in the
// main process's log (Help › Show Log Files).
watchUncaughtErrors(window);

// Start host worker wiring immediately, but keep the editor package behind
// the same deferred boundary as EditorShell. DocBlocksShell awaits this
// promise before publishing the lazy editor component.
(globalThis as { docBlocksMonacoWorkersReady?: Promise<unknown> }).docBlocksMonacoWorkersReady =
  import('./setupMonacoWorkers');

import './base.css';
import '@bendyline/squisq-react/styles';
import '@bendyline/docblocks-react/styles';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
