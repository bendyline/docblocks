/**
 * "Charts from your data": the chart half of the Insert diagram dialog.
 *
 * For each table and data file in the document, DocBlocks lists the sound
 * charts by rule, and the model picks the ones this document needs and words
 * them (`planCharts`), one source at a time — a local model serves one
 * request at a time, and the mobile host refuses a second. Picks arrive
 * ticked; the rest of each source's menu is offered under "More charts" with
 * DocBlocks' own wording. Inserting puts every ticked chart at the end of the
 * section holding its data, as one undo step, pinning the section's id where
 * a chart references it.
 */

import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import type { ContentContainer } from '@bendyline/squisq/storage';
import type { MarkdownSourceEdit } from '@bendyline/squisq/markdown';
import { normalizeSourceEdits } from '@bendyline/squisq-editor-react';
import type { ChatApi } from '@bendyline/docblocks-engine/ai/chat-once';
import {
  chartAnchor,
  compileChart,
  pinSectionEdit,
  type CompiledChart,
} from '@bendyline/docblocks-engine/ai/chart-compile';
import {
  chartCandidates,
  chartMenu,
  chartPicks,
  describeRecipe,
  fallbackCharts,
  planCharts,
  type PlannedChart,
} from '@bendyline/docblocks-engine/ai/chart-plan';
import {
  findDataSources,
  loadFileSource,
  type DataSource,
} from '@bendyline/docblocks-engine/ai/chart-sources';
import {
  documentTitle,
  planInsertions,
  type PendingInsertion,
} from '@bendyline/docblocks-engine/ai/illustrate-passages';
import { squisqSourceEditing } from './source-editing.js';

/** Charts each source's menu offers. */
const MENU_SIZE = 8;

interface ChartChoice {
  readonly key: string;
  readonly source: DataSource;
  readonly planned: PlannedChart;
  readonly compiled: CompiledChart;
  /** The model picked it (otherwise it is one of "More charts"). */
  readonly picked: boolean;
}

interface SourceState {
  readonly source: DataSource;
  readonly status: 'waiting' | 'working' | 'ready' | 'failed';
  readonly choices: readonly ChartChoice[];
  /** The model's reply could not be used, so DocBlocks chose by score. */
  readonly fallback: boolean;
  readonly message: string | null;
}

function sourceLabel(source: DataSource): string {
  if (source.kind === 'file') return source.path.split('/').pop() ?? source.path;
  return source.position > 1
    ? `${source.heading} (table ${String(source.position)})`
    : source.heading;
}

function rowNoun(source: DataSource): string {
  return source.kind === 'file'
    ? (source.path.split('/').pop() ?? 'rows').replace(/\.[^.]+$/u, '')
    : 'rows';
}

export interface AiChartSuggestionsProps {
  readonly ai: ChatApi;
  /** The document as the dialog opened on it. */
  readonly documentSource: string;
  /** The document now, for inserting into. */
  readonly getDocumentSource: () => string;
  readonly applySourceEdits: (
    edits: readonly MarkdownSourceEdit[],
    options?: { baseSource?: string },
  ) => boolean;
  /** Where the document's data files are read from; null when it has no folder. */
  readonly container: ContentContainer | null;
  /** Draws a chart's preview: the dialog's own diagram preview. */
  readonly Preview: ComponentType<{ compiled: CompiledChart }>;
  /** Called after charts were inserted. */
  readonly onInserted: (count: number) => void;
  /** Reports a run in progress, so the dialog can offer Stop and keep its backdrop. */
  readonly onBusyChange?: (busy: boolean) => void;
}

export function AiChartSuggestions({
  ai,
  documentSource,
  getDocumentSource,
  applySourceEdits,
  container,
  Preview,
  onInserted,
  onBusyChange,
}: AiChartSuggestionsProps) {
  const [states, setStates] = useState<readonly SourceState[]>(() =>
    findDataSources(documentSource).map((source) => ({
      source,
      status: 'waiting',
      choices: [],
      fallback: false,
      message: null,
    })),
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [more, setMore] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  const update = useCallback((id: string, change: (state: SourceState) => SourceState) => {
    setStates((current) =>
      current.map((state) => (state.source.id === id ? change(state) : state)),
    );
  }, []);

  const suggest = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRunning(true);
    onBusyChange?.(true);
    const title = documentTitle(documentSource);
    for (const source of findDataSources(documentSource)) {
      if (controller.signal.aborted) break;
      update(source.id, (state) => ({ ...state, status: 'working', message: null }));
      const table =
        source.kind === 'table'
          ? { headers: [...source.headers], rows: source.rows.map((row) => [...row]) }
          : container
            ? await loadFileSource(source, container)
            : null;
      if (!table) {
        update(source.id, (state) => ({
          ...state,
          status: 'failed',
          message: container
            ? `DocBlocks could not read ${sourceLabel(source)}.`
            : 'Save the document in a folder to chart its data files.',
        }));
        continue;
      }
      const noun = rowNoun(source);
      const menu = chartMenu(
        // Less the charts the document already draws from this source.
        chartCandidates(source, table),
        table,
        MENU_SIZE,
        noun,
      );
      if (menu.length === 0) {
        update(source.id, (state) => ({
          ...state,
          status: 'ready',
          message:
            source.drawn.length > 0
              ? 'The charts worth drawing from this data are already in the document.'
              : 'Nothing in this data is worth a chart: the values barely differ, or there are too few.',
        }));
        continue;
      }
      const outcome = await planCharts({
        ai,
        documentTitle: title,
        source,
        table,
        menu,
        picks: chartPicks(source, menu),
        rowNoun: noun,
        signal: controller.signal,
      });
      if (outcome.status === 'cancelled') break;
      const planned =
        outcome.status === 'failed'
          ? fallbackCharts(menu, chartPicks(source, menu))
          : outcome.charts;
      const pickedIds = new Set(planned.map((chart) => chart.item.id));
      const rest = menu
        .filter((item) => !pickedIds.has(item.id))
        .map(
          (item): PlannedChart => ({
            item,
            title: item.facts.title,
            caption: item.facts.caption,
            titleFromModel: false,
            captionFromModel: false,
          }),
        );
      const choices = [...planned, ...rest].map(
        (chart, index): ChartChoice => ({
          key: `${source.id}#${chart.item.id}`,
          source,
          planned: chart,
          compiled: compileChart(chart, source, table),
          picked: index < planned.length,
        }),
      );
      update(source.id, (state) => ({
        ...state,
        status: 'ready',
        choices,
        fallback: outcome.status !== 'planned',
        message: outcome.status === 'failed' ? outcome.message : null,
      }));
      setSelected((current) => {
        const next = new Set(current);
        for (const choice of choices) if (choice.picked) next.add(choice.key);
        return next;
      });
    }
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      setRunning(false);
      onBusyChange?.(false);
    }
  }, [ai, container, documentSource, onBusyChange, update]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void suggest();
  }, [suggest]);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const choices = states.flatMap((state) => state.choices);
  const chosen = choices.filter((choice) => selected.has(choice.key));

  const insert = useCallback(() => {
    const source = getDocumentSource();
    const pending: PendingInsertion[] = [];
    const pins: MarkdownSourceEdit[] = [];
    const pinned = new Set<string>();
    for (const choice of chosen) {
      const anchor = chartAnchor(source, choice.source);
      if (!anchor) continue;
      pending.push({ key: choice.key, passage: anchor, compiled: choice.compiled });
      if (choice.source.kind === 'table' && !pinned.has(choice.source.sectionId)) {
        pinned.add(choice.source.sectionId);
        const pin = pinSectionEdit(source, choice.source);
        if (pin) pins.push(pin);
      }
    }
    if (pending.length === 0) {
      setError('The data these charts were drawn from has changed. Suggest charts again.');
      return;
    }
    const plan = planInsertions(source, pending, squisqSourceEditing);
    const edits = normalizeSourceEdits(source, [...pins, ...plan.edits]);
    if (!edits || edits.length === 0 || !applySourceEdits(edits, { baseSource: source })) {
      setError('Switch to Write or Source view, in the Document layout, to insert charts.');
      return;
    }
    onInserted(pending.length - plan.stale.length - plan.unplaceable.length);
  }, [applySourceEdits, chosen, getDocumentSource, onInserted]);

  const toggle = (
    set: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void,
    key: string,
  ) =>
    set((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (states.length === 0) return null;

  return (
    <section className="db-ai-chart-suggestions" aria-label="Charts from your data">
      <h3>Charts from your data</h3>
      {states.map((state) => {
        const picked = state.choices.filter((choice) => choice.picked);
        const others = state.choices.filter((choice) => !choice.picked);
        const showMore = more.has(state.source.id);
        const rows = (list: readonly ChartChoice[]) => (
          <ul className="db-ai-chart-list">
            {list.map((choice) => {
              const recipe = choice.planned.item.candidate.recipe;
              return (
                <li key={choice.key} className="db-ai-chart-choice">
                  <label className="db-ai-chart-choice-head">
                    <input
                      type="checkbox"
                      checked={selected.has(choice.key)}
                      onChange={() => toggle(setSelected, choice.key)}
                    />
                    <span className="db-ai-chart-choice-title">{choice.compiled.title}</span>
                  </label>
                  <p className="db-ai-chart-choice-caption">{choice.planned.caption}</p>
                  <p className="db-ai-note">{describeRecipe(recipe, rowNoun(choice.source))}</p>
                  <button
                    type="button"
                    className="db-ai-link-button"
                    aria-expanded={opened.has(choice.key)}
                    onClick={() => toggle(setOpened, choice.key)}
                  >
                    {opened.has(choice.key) ? 'Hide preview' : 'Preview'}
                  </button>
                  {opened.has(choice.key) && <Preview compiled={choice.compiled} />}
                </li>
              );
            })}
          </ul>
        );
        return (
          <div key={state.source.id} className="db-ai-chart-source">
            <h4>
              {sourceLabel(state.source)}
              <span className="db-ai-note">
                {' '}
                {state.source.kind === 'file'
                  ? 'data file'
                  : `table, ${String(state.source.rows.length)} rows`}
              </span>
            </h4>
            {state.status === 'waiting' && <p className="db-ai-note">Waiting…</p>}
            {state.status === 'working' && (
              <p className="db-ai-progress" role="status">
                <span className="db-ai-spinner" aria-hidden="true" /> Choosing charts…
              </p>
            )}
            {state.message && (
              <p className={state.status === 'failed' ? 'db-ai-error' : 'db-ai-note'}>
                {state.message}
              </p>
            )}
            {state.fallback && state.choices.length > 0 && (
              <p className="db-ai-note">
                The AI&apos;s answer could not be used, so these are the charts with the biggest
                differences, in DocBlocks&apos; own words.
              </p>
            )}
            {picked.length > 0 && rows(picked)}
            {others.length > 0 && (
              <>
                <button
                  type="button"
                  className="db-ai-link-button"
                  aria-expanded={showMore}
                  onClick={() => toggle(setMore, state.source.id)}
                >
                  {showMore ? 'Fewer charts' : `More charts (${String(others.length)})`}
                </button>
                {showMore && rows(others)}
              </>
            )}
          </div>
        );
      })}
      {error && (
        <p className="db-ai-error" role="alert">
          {error}
        </p>
      )}
      <div className="db-ai-chart-actions">
        {running ? (
          <button type="button" onClick={() => controllerRef.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="button" className="db-ai-secondary-action" onClick={() => void suggest()}>
            Suggest again
          </button>
        )}
        <button type="button" disabled={chosen.length === 0} onClick={insert}>
          {chosen.length === 1 ? 'Insert 1 chart' : `Insert ${String(chosen.length)} charts`}
        </button>
      </div>
    </section>
  );
}
