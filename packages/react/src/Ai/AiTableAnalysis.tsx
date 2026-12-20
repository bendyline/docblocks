/**
 * "Analyze table…": what one table shows, from a right-click on it.
 *
 * Opening it reads the table and runs two calls, one after the other (a
 * local model serves one request at a time): the charts worth drawing from
 * it, chosen and worded by the model from DocBlocks' own menu
 * (`planCharts`), then a few findings about it, every number checked
 * against the table (`writeFindings`). Below them the person can ask for
 * more charts in their own words (`requestCharts`); each request adds a
 * turn with the charts that answer it.
 *
 * Nothing goes into the document until Insert: ticked charts at the end of
 * the table's section, ticked findings as a list right after the table, as
 * one undo step. The model's chart picks arrive ticked; findings arrive
 * unticked, since prose in the person's document is theirs to choose.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import type { MarkdownSourceEdit } from '@bendyline/squisq/markdown';
import { normalizeSourceEdits } from '@bendyline/squisq-editor-react';
import { Dialog } from '../components/Dialog.js';
import type { ChatApi } from '@bendyline/docblocks-engine/ai/chat-once';
import { enumerateCharts } from '@bendyline/docblocks-engine/ai/chart-candidates';
import {
  chartAnchor,
  compileChart,
  pinSectionEdit,
  type CompiledChart,
} from '@bendyline/docblocks-engine/ai/chart-compile';
import {
  alreadyDrawn,
  chartMenu,
  describeRecipe,
  fallbackCharts,
  planCharts,
  type ChartMenuItem,
  type PlannedChart,
} from '@bendyline/docblocks-engine/ai/chart-plan';
import { profileTable } from '@bendyline/docblocks-engine/ai/chart-profile';
import {
  chartableSummary,
  REQUEST_CHARACTERS,
  requestCharts,
  requestMenu,
} from '@bendyline/docblocks-engine/ai/chart-request';
import {
  unavailableTableMessage,
  type LocatedTable,
} from '@bendyline/docblocks-engine/ai/chart-sources';
import {
  documentTitle,
  planInsertions,
  type InsertableBlock,
  type PendingInsertion,
} from '@bendyline/docblocks-engine/ai/illustrate-passages';
import { squisqSourceEditing } from './source-editing.js';
import {
  columnSummaries,
  findingsMarkdown,
  writeFindings,
  type FindingBasis,
  type TableFinding,
} from '@bendyline/docblocks-engine/ai/table-findings';

/** Charts the first run's menu offers the model. */
const MENU_SIZE = 10;
/** Charts the model picks on opening. */
const PICKS = 3;
/** Scatter plots that menu holds at most. */
const MAX_SCATTER = 3;
const ROW_NOUN = 'rows';

interface ChartChoice {
  readonly key: string;
  readonly planned: PlannedChart;
  readonly compiled: CompiledChart;
  /** The model picked it (otherwise it is one of "More charts"). */
  readonly picked: boolean;
}

type Phase = 'waiting' | 'working' | 'ready' | 'failed' | 'stopped';

interface ChartsState {
  readonly status: Phase;
  readonly choices: readonly ChartChoice[];
  /** The model's reply could not be used, so DocBlocks chose by score. */
  readonly fallback: boolean;
  readonly message: string | null;
}

interface FindingsState {
  readonly status: Phase;
  readonly items: readonly TableFinding[];
  readonly fallback: boolean;
  readonly message: string | null;
}

interface AskTurn {
  readonly id: number;
  readonly request: string;
  readonly status: Phase;
  readonly choices: readonly ChartChoice[];
  readonly reply: string | null;
}

export interface AiTableAnalysisProps {
  readonly ai: ChatApi;
  /** The table the person right-clicked, as found in the document. */
  readonly target: LocatedTable;
  /** The document as the dialog opened on it. */
  readonly documentSource: string;
  /** The document now, for inserting into. */
  readonly getDocumentSource: () => string;
  readonly applySourceEdits: (
    edits: readonly MarkdownSourceEdit[],
    options?: { baseSource?: string },
  ) => boolean;
  /** Draws a chart's preview: the diagram dialog's own. */
  readonly Preview: ComponentType<{ compiled: CompiledChart }>;
  readonly onClose: () => void;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function insertLabel(charts: number, findings: number): string {
  if (charts > 0 && findings > 0) {
    return `Insert ${plural(charts, 'chart')} and ${plural(findings, 'finding')}`;
  }
  if (findings > 0) return `Insert ${plural(findings, 'finding')}`;
  if (charts > 0) return `Insert ${plural(charts, 'chart')}`;
  return 'Insert';
}

function asChoices(
  planned: readonly PlannedChart[],
  picked: number,
  keyPrefix: string,
  compile: (chart: PlannedChart) => CompiledChart,
): ChartChoice[] {
  return planned.map((chart, index) => ({
    key: `${keyPrefix}#${chart.item.candidate.signature}`,
    planned: chart,
    compiled: compile(chart),
    picked: index < picked,
  }));
}

/** The menu's charts the model did not pick, in DocBlocks' own words. */
function unpicked(menu: readonly ChartMenuItem[], picked: readonly PlannedChart[]): PlannedChart[] {
  const ids = new Set(picked.map((chart) => chart.item.id));
  return menu
    .filter((item) => !ids.has(item.id))
    .map((item) => ({
      item,
      title: item.facts.title,
      caption: item.facts.caption,
      titleFromModel: false,
      captionFromModel: false,
    }));
}

export function AiTableAnalysisDialog({
  ai,
  target,
  documentSource,
  getDocumentSource,
  applySourceEdits,
  Preview,
  onClose,
}: AiTableAnalysisProps) {
  const source = target.status === 'found' ? target.source : null;
  const table = useMemo(
    () =>
      source
        ? { headers: [...source.headers], rows: source.rows.map((row) => [...row]) }
        : { headers: [], rows: [] },
    [source],
  );
  const profile = useMemo(() => profileTable(table.headers, table.rows), [table]);
  const title = useMemo(() => documentTitle(documentSource), [documentSource]);
  const compile = useCallback(
    (chart: PlannedChart) => compileChart(chart, source!, table),
    [source, table],
  );

  const [charts, setCharts] = useState<ChartsState>({
    status: 'waiting',
    choices: [],
    fallback: false,
    message: null,
  });
  const [findings, setFindings] = useState<FindingsState>({
    status: 'waiting',
    items: [],
    fallback: false,
    message: null,
  });
  const [turns, setTurns] = useState<readonly AskTurn[]>([]);
  const [request, setRequest] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState<'analysis' | 'ask' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const turnRef = useRef(0);

  const tick = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    setSelected((current) => new Set([...current, ...keys]));
  }, []);

  const analyze = useCallback(async () => {
    if (!source) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy('analysis');
    setError(null);
    const candidates = enumerateCharts(profile, { thorough: true }).filter(
      (candidate) => !alreadyDrawn(candidate.recipe, source.drawn),
    );
    const menu = chartMenu(candidates, table, MENU_SIZE, ROW_NOUN, { maxScatter: MAX_SCATTER });
    const finish = () => {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(null);
      }
    };

    // Charts first: the model picks from DocBlocks' menu and words them.
    let picked: readonly PlannedChart[] = [];
    if (menu.length === 0) {
      setCharts({
        status: 'ready',
        choices: [],
        fallback: false,
        message:
          source.drawn.length > 0
            ? 'The charts worth drawing from this table are already in the document.'
            : 'Nothing in this table is worth a chart: its values do not differ, or there are too few.',
      });
    } else {
      setCharts((state) => ({ ...state, status: 'working', message: null }));
      const picks = Math.min(PICKS, menu.length);
      const outcome = await planCharts({
        ai,
        documentTitle: title,
        source,
        table,
        menu,
        picks,
        rowNoun: ROW_NOUN,
        signal: controller.signal,
      });
      if (outcome.status === 'cancelled') {
        setCharts((state) => ({ ...state, status: 'stopped' }));
        setFindings((state) => ({ ...state, status: 'stopped' }));
        finish();
        return;
      }
      picked = outcome.status === 'failed' ? fallbackCharts(menu, picks) : outcome.charts;
      const choices = asChoices(
        [...picked, ...unpicked(menu, picked)],
        picked.length,
        'chart',
        compile,
      );
      setCharts({
        status: 'ready',
        choices,
        fallback: outcome.status !== 'planned',
        message: outcome.status === 'failed' ? outcome.message : null,
      });
      tick(choices.filter((choice) => choice.picked).map((choice) => choice.key));
    }

    // Then findings, from the same facts.
    setFindings((state) => ({ ...state, status: 'working', message: null }));
    const basis: FindingBasis = { profile, summaries: columnSummaries(profile), menu };
    const written = await writeFindings({
      ai,
      documentTitle: title,
      source,
      basis,
      signal: controller.signal,
    });
    if (written.status === 'cancelled') {
      setFindings((state) => ({ ...state, status: 'stopped' }));
    } else if (written.status === 'failed') {
      setFindings({ status: 'failed', items: [], fallback: false, message: written.message });
    } else {
      setFindings({
        status: 'ready',
        items: written.findings,
        fallback: written.status === 'fallback',
        message: written.findings.length === 0 ? 'DocBlocks found nothing to say about it.' : null,
      });
    }
    finish();
  }, [ai, compile, profile, source, table, tick, title]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void analyze();
  }, [analyze]);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const ask = useCallback(async () => {
    const words = request.trim();
    if (!source || !words || busy) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const id = ++turnRef.current;
    setBusy('ask');
    setError(null);
    setRequest('');
    setTurns((current) => [
      ...current,
      { id, request: words, status: 'working', choices: [], reply: null },
    ]);
    const update = (change: Partial<AskTurn>) =>
      setTurns((current) =>
        current.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)),
      );
    const { menu, fits } = requestMenu(source, table, words, ROW_NOUN);
    const outcome = await requestCharts({
      ai,
      documentTitle: title,
      source,
      request: words,
      menu,
      fits,
      rowNoun: ROW_NOUN,
      signal: controller.signal,
    });
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      setBusy(null);
    }
    if (outcome.status === 'cancelled') {
      update({ status: 'stopped', reply: 'Stopped.' });
      return;
    }
    if (outcome.status === 'failed') {
      update({ status: 'failed', reply: outcome.message });
      return;
    }
    const choices = asChoices(outcome.charts, outcome.charts.length, `ask-${String(id)}`, compile);
    tick(choices.map((choice) => choice.key));
    update({
      status: 'ready',
      choices,
      reply:
        choices.length === 0
          ? `None of the charts DocBlocks can draw from this table shows that. ${chartableSummary(profile)}`.trim()
          : outcome.status === 'fallback'
            ? 'The AI’s answer could not be used, so this is the chart that best fits your words.'
            : choices.length === 1
              ? 'Here is a chart for that.'
              : `Here are ${String(choices.length)} charts for that.`,
    });
  }, [ai, busy, compile, profile, request, source, table, tick, title]);

  const stop = useCallback(() => controllerRef.current?.abort(), []);

  // An example request in the table's own words: "Download against Docbench".
  const askExample = useMemo(() => {
    const measures = profile.columns.filter(
      (column) => column.role === 'measure' && column.index !== profile.labelColumn,
    );
    const label =
      profile.labelColumn === null ? null : (profile.columns[profile.labelColumn]?.name ?? null);
    if (measures.length >= 2) {
      return `For example: ${measures[1]!.name} against ${measures[0]!.name}`;
    }
    if (measures[0] && label) return `For example: ${measures[0].name} by ${label}`;
    return 'What would you like to see?';
  }, [profile]);

  const allCharts = [...charts.choices, ...turns.flatMap((turn) => turn.choices)];
  const chosenCharts = allCharts.filter((choice) => selected.has(choice.key));
  const chosenFindings = findings.items.filter((finding) => selected.has(finding.key));

  const insert = useCallback(() => {
    if (!source) return;
    const markdown = getDocumentSource();
    const anchor = chartAnchor(markdown, source);
    if (!anchor) {
      setError('The table has changed since it was analyzed. Close this and analyze it again.');
      return;
    }
    const pending: PendingInsertion<InsertableBlock>[] = [];
    if (chosenFindings.length > 0) {
      const list = findingsMarkdown(chosenFindings);
      pending.push({
        key: 'findings',
        passage: anchor,
        compiled: { placement: 'afterBlock', render: () => list },
      });
    }
    const seen = new Set<string>();
    for (const choice of chosenCharts) {
      // A chart asked for twice goes in once.
      const signature = choice.planned.item.candidate.signature;
      if (seen.has(signature)) continue;
      seen.add(signature);
      pending.push({ key: choice.key, passage: anchor, compiled: choice.compiled });
    }
    const pin = chosenCharts.length > 0 ? pinSectionEdit(markdown, source) : null;
    const plan = planInsertions(markdown, pending, squisqSourceEditing);
    const edits = normalizeSourceEdits(markdown, [...(pin ? [pin] : []), ...plan.edits]);
    if (!edits || edits.length === 0 || !applySourceEdits(edits, { baseSource: markdown })) {
      setError('Switch to Write or Source view, in the Document layout, to insert.');
      return;
    }
    onClose();
  }, [applySourceEdits, chosenCharts, chosenFindings, getDocumentSource, onClose, source]);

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

  const progress = (label: string) => (
    <span className="db-ai-analysis-progress" role="status">
      <span className="db-ai-spinner" aria-hidden="true" /> {label}
      <button type="button" className="db-ai-link-button" onClick={stop}>
        Stop
      </button>
    </span>
  );

  const cards = (list: readonly ChartChoice[], previewShown: boolean) => (
    <ul className="db-ai-chart-gallery">
      {list.map((choice) => {
        const showPreview = previewShown !== opened.has(choice.key);
        return (
          <li key={choice.key} className="db-ai-chart-choice db-ai-chart-card">
            <label className="db-ai-chart-choice-head">
              <input
                type="checkbox"
                checked={selected.has(choice.key)}
                onChange={() => toggle(setSelected, choice.key)}
              />
              <span className="db-ai-chart-choice-title">{choice.compiled.title}</span>
            </label>
            <p className="db-ai-chart-choice-caption">{choice.planned.caption}</p>
            <p className="db-ai-note">
              {describeRecipe(choice.planned.item.candidate.recipe, ROW_NOUN)}
            </p>
            <button
              type="button"
              className="db-ai-link-button"
              aria-expanded={showPreview}
              onClick={() => toggle(setOpened, choice.key)}
            >
              {showPreview ? 'Hide preview' : 'Preview'}
            </button>
            {showPreview && <Preview compiled={choice.compiled} />}
          </li>
        );
      })}
    </ul>
  );

  const footer = (
    <>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        disabled={chosenCharts.length + chosenFindings.length === 0}
        onClick={insert}
      >
        {insertLabel(
          new Set(chosenCharts.map((choice) => choice.planned.item.candidate.signature)).size,
          chosenFindings.length,
        )}
      </button>
    </>
  );

  if (!source) {
    return (
      <Dialog
        title="Analyze table"
        onClose={onClose}
        className="db-ai-draft-dialog db-ai-table-analysis"
        footer={
          <button type="button" onClick={onClose}>
            Close
          </button>
        }
      >
        <p className="db-ai-note" role="status">
          {target.status === 'unavailable'
            ? unavailableTableMessage(target.reason)
            : 'DocBlocks could not read this table.'}
        </p>
      </Dialog>
    );
  }

  const picked = charts.choices.filter((choice) => choice.picked);
  const stopped = busy === null && (charts.status === 'stopped' || findings.status === 'stopped');
  const others = charts.choices.filter((choice) => !choice.picked);

  return (
    <Dialog
      title="Analyze table"
      onClose={onClose}
      size="wide"
      closeOnBackdrop={busy === null}
      className="db-ai-draft-dialog db-ai-diagram-dialog db-ai-table-analysis"
      footer={footer}
    >
      <p className="db-ai-note">
        {source.heading ? <>The table in “{source.heading}”, </> : <>A table of </>}
        {plural(source.rows.length, 'row')} and {plural(source.headers.length, 'column')}. DocBlocks
        reads the numbers itself; the AI chooses what is worth showing and words it.
      </p>

      <section className="db-ai-analysis-section" aria-labelledby="db-ai-analysis-charts">
        <div className="db-ai-analysis-head">
          <h3 id="db-ai-analysis-charts">Charts</h3>
          {charts.status === 'working' && progress('Choosing charts…')}
        </div>
        {charts.status === 'waiting' && <p className="db-ai-note">Reading the table…</p>}
        {charts.status === 'stopped' && charts.choices.length === 0 && (
          <p className="db-ai-note">Stopped.</p>
        )}
        {stopped && (
          <button type="button" className="db-ai-secondary-action" onClick={() => void analyze()}>
            Analyze again
          </button>
        )}
        {charts.message && (
          <p className={charts.status === 'failed' ? 'db-ai-error' : 'db-ai-note'}>
            {charts.message}
          </p>
        )}
        {charts.fallback && charts.choices.length > 0 && (
          <p className="db-ai-note">
            The AI&apos;s answer could not be used, so these are the charts with the biggest
            differences, in DocBlocks&apos; own words.
          </p>
        )}
        {picked.length > 0 && cards(picked, true)}
        {others.length > 0 && (
          <>
            <button
              type="button"
              className="db-ai-link-button"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              {moreOpen ? 'Fewer charts' : `More charts (${String(others.length)})`}
            </button>
            {moreOpen && cards(others, false)}
          </>
        )}
      </section>

      <section className="db-ai-analysis-section" aria-labelledby="db-ai-analysis-findings">
        <div className="db-ai-analysis-head">
          <h3 id="db-ai-analysis-findings">Findings</h3>
          {findings.status === 'working' && progress('Looking for findings…')}
        </div>
        {findings.status === 'waiting' && <p className="db-ai-note">After the charts.</p>}
        {findings.status === 'stopped' && <p className="db-ai-note">Stopped.</p>}
        {findings.message && (
          <p className={findings.status === 'failed' ? 'db-ai-error' : 'db-ai-note'}>
            {findings.message}
          </p>
        )}
        {findings.fallback && findings.items.length > 0 && (
          <p className="db-ai-note">
            The AI&apos;s findings did not match the table&apos;s numbers, so these are
            DocBlocks&apos; own.
          </p>
        )}
        {findings.items.length > 0 && (
          <>
            <ul className="db-ai-finding-list">
              {findings.items.map((finding) => (
                <li key={finding.key}>
                  <label className="db-ai-finding">
                    <input
                      type="checkbox"
                      checked={selected.has(finding.key)}
                      onChange={() => toggle(setSelected, finding.key)}
                    />
                    <span>{finding.text}</span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="db-ai-note">Ticked findings go in as a list right after the table.</p>
          </>
        )}
      </section>

      <section className="db-ai-analysis-section" aria-labelledby="db-ai-analysis-ask">
        <h3 id="db-ai-analysis-ask">Ask for a chart</h3>
        {turns.map((turn) => (
          <div key={turn.id} className="db-ai-analysis-turn">
            <p className="db-ai-analysis-request">{turn.request}</p>
            {turn.reply && (
              <p className={turn.status === 'failed' ? 'db-ai-error' : 'db-ai-note'}>
                {turn.reply}
              </p>
            )}
            {turn.choices.length > 0 && cards(turn.choices, true)}
          </div>
        ))}
        <form
          className="db-ai-analysis-ask"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <textarea
            value={request}
            rows={2}
            maxLength={REQUEST_CHARACTERS}
            aria-label="Ask for a chart"
            placeholder={askExample}
            onChange={(event) => setRequest(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void ask();
              }
            }}
          />
          {busy === 'ask' ? (
            progress('Choosing…')
          ) : (
            <button type="submit" disabled={busy !== null || request.trim().length === 0}>
              Ask
            </button>
          )}
        </form>
        {busy === 'analysis' && (
          <p className="db-ai-note">You can ask once the charts and findings are ready.</p>
        )}
      </section>

      {error && (
        <p className="db-ai-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
