/**
 * Burn in the site E2E tests that a change added or edited.
 *
 * A test that races the app passes almost every time on an idle machine and
 * fails only when the browser is starved at the wrong moment. One pass of the
 * gate cannot tell such a test from a sound one: `adaptive-shell.spec.ts` once
 * passed every PR and main run and then failed a release gate on identical
 * code, because its probe sometimes snapshotted the page before a lazy editor
 * had mounted. Run in parallel, it failed about once in 80 runs.
 *
 * So before a change merges, this repeats every test whose own code the change
 * touched, with several workers loading the machine, and fails on any failure.
 * It costs little because it selects tests, not files: a one-test edit to a
 * 1,000-line spec burns in that one test. It stops at the first failure: one
 * is the verdict, and running the rest of the repeats only delays it (a flaky
 * new test once failed six minutes in and was reported 55 minutes later).
 *
 *   npm run test:e2e:burn-in                  # against the merge base with origin/main
 *   npm run test:e2e:burn-in -- --base=<ref>
 *
 * Scope:
 * - Tests the root Playwright config runs (site + touch-device projects). The
 *   desktop and VS Code suites launch one Electron or workbench at a time and
 *   cannot be loaded this way.
 * - Spec files only. A shared helper runs under every test, so burning one in
 *   means burning in the whole suite; those changes get the ordinary gate.
 * - A change inside a spec but outside every test body (a helper function, a
 *   hook, a describe-level skip) selects every test in that file, while the
 *   run budget allows. A change that reaches more tests than the budget can
 *   repeat burns in only the tests it added or edited, fewer times each; its
 *   changes outside any test go to the ordinary run, like a shared helper.
 *
 * In CI it runs on pull requests only: push and release builds have no change
 * under review, and they ran this when the change was a pull request.
 */

import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const playwrightCli = path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js');

/** Specs the root config deliberately does not run (see playwright.config.ts). */
const ROOT_CONFIG_EXCLUDED = /(?:^|\/)(?:offline|cross-browser)\.spec\.ts$/u;
const SPEC_FILE = /^e2e\/(?:.+\/)?[^/]+\.spec\.ts$/u;

/**
 * Test runs per burn-in, shared across the selected tests. One edited test
 * gets the maximum repeats; a pull request that edits dozens shares the budget
 * and gets fewer each, down to MIN_REPEAT_EACH. A change reaching more tests
 * than the budget can repeat that often is narrowed to the tests it added or
 * edited, and those are repeated as often as the budget allows, but at least
 * NARROWED_MIN_REPEAT_EACH times (chooseLocations). Before that, the floor
 * alone decided: a branch that touched most specs burned in 268 tests x5, so
 * 1,340 runs and 55 minutes of every pull request run.
 */
const RUN_BUDGET = 200;
const MIN_REPEAT_EACH = 5;
const MAX_REPEAT_EACH = 30;
/**
 * Twice is still two passes under parallel load. The ordinary run adds a third,
 * serialized pass, and the high-rate races this step exists for show up in it.
 */
const NARROWED_MIN_REPEAT_EACH = 2;

export function repeatEachFor(listedTests: number, minimum: number = MIN_REPEAT_EACH): number {
  if (listedTests < 1) return MAX_REPEAT_EACH;
  return Math.max(minimum, Math.min(MAX_REPEAT_EACH, Math.floor(RUN_BUDGET / listedTests)));
}

/** One `test(...)` declaration and the lines its call spans, 1-based inclusive. */
export interface TestDeclaration {
  readonly line: number;
  readonly endLine: number;
}

export interface ChangedSpec {
  readonly file: string;
  /** Changed lines in the working-tree file, or 'all' for a new file. */
  readonly lines: ReadonlySet<number> | 'all';
}

/**
 * Which new-file lines each file's hunks touch, from `git diff --unified=0`.
 *
 * A pure deletion has no new lines; it marks the lines either side of the gap
 * so a test that only lost a line still counts as changed.
 */
export function parseChangedLines(diff: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>();
  let current: Set<number> | null = null;
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        current = null;
        continue;
      }
      const file = target.replace(/^b\//u, '');
      current = changed.get(file) ?? new Set<number>();
      changed.set(file, current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (!hunk || !current) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count === 0) {
      current.add(Math.max(1, start));
      current.add(start + 1);
      continue;
    }
    for (let offset = 0; offset < count; offset += 1) current.add(start + offset);
  }
  return changed;
}

const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail', 'slow']);

function isTestCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return expression.text === 'test';
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'test' &&
    TEST_MODIFIERS.has(expression.name.text)
  );
}

function isFunctionLike(node: ts.Node): boolean {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function parseSpec(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
}

function lineOf(sourceFile: ts.SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

/**
 * Lines holding at least one token. A blank separator or a reworded comment
 * changes no behaviour, and one between two tests would otherwise read as a
 * change outside every test and select the whole file.
 */
export function findCodeLines(source: string, fileName = 'spec.ts'): Set<number> {
  const sourceFile = parseSpec(source, fileName);
  const lines = new Set<number>();
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
      return;
    }
    const children = node.getChildren(sourceFile);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    if (node.kind === ts.SyntaxKind.EndOfFileToken) return;
    const last = lineOf(sourceFile, node.getEnd());
    for (let line = lineOf(sourceFile, node.getStart(sourceFile)); line <= last; line += 1) {
      lines.add(line);
    }
  };
  visit(sourceFile);
  return lines;
}

/**
 * Every `test(title, fn)` in a spec, including `.only/.skip/.fixme/.fail` and
 * computed titles such as a template per theme. A conditional
 * `test.skip(condition, 'reason')` declares nothing and is left out: it has no
 * function after its first argument, or that argument is itself the function.
 */
export function findTestDeclarations(source: string, fileName = 'spec.ts'): TestDeclaration[] {
  const sourceFile = parseSpec(source, fileName);
  const declarations: TestDeclaration[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      isTestCallee(node.expression) &&
      node.arguments.length >= 2 &&
      !isFunctionLike(node.arguments[0]) &&
      node.arguments.slice(1).some(isFunctionLike)
    ) {
      declarations.push({
        line: lineOf(sourceFile, node.getStart(sourceFile)),
        endLine: lineOf(sourceFile, node.getEnd()),
      });
      // Nested declarations would be a Playwright error; nothing to find inside.
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declarations;
}

/** What one changed spec contributes to a burn-in, as Playwright locations. */
export interface SpecSelection {
  /** Tests whose own code changed: each edited test, or the whole of a new spec. */
  readonly direct: readonly string[];
  /**
   * The spec, when a change outside every test (a helper, a hook, a
   * describe-level skip) reaches all of its tests; otherwise null.
   */
  readonly wholeFile: string | null;
}

/**
 * The tests a spec's changed lines select. A changed line of code inside a
 * test selects that test; one outside every test selects the whole file.
 */
export function selectLocations(
  file: string,
  source: string,
  lines: ReadonlySet<number> | 'all',
): SpecSelection {
  const declarations = findTestDeclarations(source, file);
  if (declarations.length === 0) return { direct: [], wholeFile: null };
  if (lines === 'all') return { direct: [file], wholeFile: null };
  const codeLines = findCodeLines(source, file);
  const selected = new Set<number>();
  let outsideEveryTest = false;
  for (const line of lines) {
    if (!codeLines.has(line)) continue;
    const owner = declarations.find((test) => line >= test.line && line <= test.endLine);
    if (owner) selected.add(owner.line);
    else outsideEveryTest = true;
  }
  return {
    direct: [...selected].sort((a, b) => a - b).map((line) => `${file}:${line}`),
    wholeFile: outsideEveryTest ? file : null,
  };
}

/** Every location the change reaches: whole specs where a helper changed. */
export function reachOf(selections: readonly SpecSelection[]): string[] {
  return selections.flatMap(({ direct, wholeFile }) => (wholeFile ? [wholeFile] : [...direct]));
}

export interface BurnInPlan {
  readonly locations: string[];
  /** Specs whose changes outside any test are left to the ordinary run. */
  readonly leftToOrdinaryRun: string[];
  /** The fewest repeats repeatEachFor may give the burned-in tests. */
  readonly minRepeatEach: number;
  /** Whether the change reached more tests than the budget, narrowing it. */
  readonly narrowed: boolean;
}

/**
 * What to burn in, given how many tests the change's whole reach lists.
 * Within the budget, all of it, at least MIN_REPEAT_EACH times. Past it, only
 * the tests the change added or edited, at least NARROWED_MIN_REPEAT_EACH
 * times; a change outside a spec's tests is then treated like a change to a
 * shared helper and left to the ordinary run.
 */
export function chooseLocations(
  selections: readonly SpecSelection[],
  reachedTests: number,
): BurnInPlan {
  if (reachedTests * MIN_REPEAT_EACH <= RUN_BUDGET) {
    return {
      locations: reachOf(selections),
      leftToOrdinaryRun: [],
      minRepeatEach: MIN_REPEAT_EACH,
      narrowed: false,
    };
  }
  return {
    locations: selections.flatMap(({ direct }) => direct),
    leftToOrdinaryRun: selections.flatMap(({ wholeFile }) => (wholeFile ? [wholeFile] : [])),
    minRepeatEach: NARROWED_MIN_REPEAT_EACH,
    narrowed: true,
  };
}

function git(args: readonly string[]): { ok: boolean; stdout: string } {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', windowsHide: true });
  return { ok: result.status === 0, stdout: result.stdout ?? '' };
}

function refExists(ref: string): boolean {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;
}

type BaseResolution = { kind: 'base'; ref: string } | { kind: 'skip'; reason: string };

/**
 * What to diff against.
 *
 * Locally that is the merge base with origin/main, so commits that landed on
 * main after this branch forked are not mistaken for this branch's changes.
 * A pull request checkout is a shallow merge commit with no history to find a
 * merge base in, but the base branch tip is exactly what it was merged onto.
 */
function resolveBase(explicit: string | undefined): BaseResolution {
  if (explicit) {
    if (!refExists(explicit)) throw new Error(`--base ${explicit} is not a commit in this clone.`);
    return { kind: 'base', ref: explicit };
  }

  const pullRequestBase = process.env.GITHUB_BASE_REF;
  if (pullRequestBase) {
    const ref = `origin/${pullRequestBase}`;
    if (!refExists(ref)) {
      const fetched = git([
        'fetch',
        '--no-tags',
        '--depth=1',
        'origin',
        `+refs/heads/${pullRequestBase}:refs/remotes/${ref}`,
      ]);
      if (!fetched.ok || !refExists(ref)) {
        throw new Error(`Could not fetch ${ref} to find the tests this pull request changed.`);
      }
    }
    return { kind: 'base', ref };
  }

  if (process.env.CI) {
    return { kind: 'skip', reason: 'not a pull request, so there is no change under review' };
  }

  for (const candidate of ['origin/main', 'main']) {
    if (!refExists(candidate)) continue;
    const mergeBase = git(['merge-base', 'HEAD', candidate]);
    return { kind: 'base', ref: mergeBase.ok ? mergeBase.stdout.trim() : candidate };
  }
  return { kind: 'skip', reason: 'neither origin/main nor main exists to compare against' };
}

/** Spec files the change touched, as working-tree paths with changed lines. */
function changedSpecs(base: string): ChangedSpec[] {
  const diff = git(['diff', '--unified=0', '--no-color', '--no-ext-diff', base, '--', 'e2e']);
  if (!diff.ok) throw new Error(`git diff against ${base} failed.`);
  const specs: ChangedSpec[] = [...parseChangedLines(diff.stdout)].map(([file, lines]) => ({
    file,
    lines,
  }));
  // `git diff` does not see a spec that has never been added.
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', 'e2e']);
  for (const file of untracked.stdout.split(/\r?\n/u).filter(Boolean)) {
    specs.push({ file, lines: 'all' });
  }
  return specs.filter(({ file }) => SPEC_FILE.test(file) && !ROOT_CONFIG_EXCLUDED.test(file));
}

function intFromEnvironment(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${raw}.`);
  }
  return value;
}

/** How many tests the root config lists at these locations. */
function countTests(
  locations: readonly string[],
  passthrough: readonly string[],
  env: NodeJS.ProcessEnv,
): { ok: true; tests: number } | { ok: false; status: number } {
  const listed = spawnSync(
    process.execPath,
    [playwrightCli, 'test', ...locations, '--list', '--reporter=list', ...passthrough],
    { cwd: repoRoot, env, encoding: 'utf8', windowsHide: true },
  );
  if (listed.status !== 0) {
    process.stderr.write(listed.stdout + listed.stderr);
    return { ok: false, status: listed.status ?? 1 };
  }
  return { ok: true, tests: Number(/^Total: (\d+) tests?\b/mu.exec(listed.stdout)?.[1] ?? 0) };
}

/**
 * Enough workers to load the machine, not so many that the browsers starve
 * past the assertion timeouts. A 4-vCPU CI runner gets 2.
 */
function defaultWorkers(): number {
  return Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 2)));
}

export async function runBurnIn(argv: readonly string[]): Promise<number> {
  const explicitBase = argv.find((arg) => arg.startsWith('--base='))?.slice('--base='.length);
  const passthrough = argv.filter((arg) => !arg.startsWith('--base='));
  const base = resolveBase(explicitBase);
  if (base.kind === 'skip') {
    process.stdout.write(`E2E burn-in skipped: ${base.reason}.\n`);
    return 0;
  }

  const selections: SpecSelection[] = [];
  for (const spec of changedSpecs(base.ref)) {
    let source: string;
    try {
      source = await readFile(path.join(repoRoot, spec.file), 'utf8');
    } catch {
      continue; // Renamed away or deleted in the working tree.
    }
    selections.push(selectLocations(spec.file, source, spec.lines));
  }
  const reach = reachOf(selections);
  if (reach.length === 0) {
    process.stdout.write(`E2E burn-in: no site E2E test changed since ${base.ref}.\n`);
    return 0;
  }

  // The gate built every package before this step; skip the config's local
  // rebuild.
  const env = { ...process.env, DOCBLOCKS_E2E_PREBUILT: '1' };
  const noTestMessage = `E2E burn-in: the changed specs since ${base.ref} hold no test the root config runs.\n`;
  const reached = countTests(reach, passthrough, env);
  if (!reached.ok) return reached.status;
  if (reached.tests === 0) {
    process.stdout.write(noTestMessage);
    return 0;
  }

  const plan = chooseLocations(selections, reached.tests);
  const { locations, leftToOrdinaryRun } = plan;
  let listedTests = reached.tests;
  if (plan.narrowed) {
    process.stdout.write(
      `E2E burn-in: the change reaches ${reached.tests} tests, more than ${RUN_BUDGET} runs can repeat ${MIN_REPEAT_EACH} times each, ` +
        `so only the tests it added or edited are burned in, at least ${plan.minRepeatEach} times each.\n` +
        (leftToOrdinaryRun.length > 0
          ? 'Changes outside any test in these specs are left to the ordinary run:\n' +
            leftToOrdinaryRun.map((file) => `  ${file}\n`).join('')
          : ''),
    );
    if (locations.length === 0) {
      process.stdout.write(
        `E2E burn-in: no site E2E test was added or edited since ${base.ref}.\n`,
      );
      return 0;
    }
  }
  if (leftToOrdinaryRun.length > 0) {
    const narrowed = countTests(locations, passthrough, env);
    if (!narrowed.ok) return narrowed.status;
    if (narrowed.tests === 0) {
      process.stdout.write(noTestMessage);
      return 0;
    }
    listedTests = narrowed.tests;
  }

  const repeatEach = intFromEnvironment(
    'DOCBLOCKS_BURN_IN_REPEAT',
    repeatEachFor(listedTests, plan.minRepeatEach),
  );
  const workers = intFromEnvironment('DOCBLOCKS_BURN_IN_WORKERS', defaultWorkers());
  process.stdout.write(
    `E2E burn-in: ${listedTests} tests x${repeatEach} with ${workers} workers, changed since ${base.ref}:\n` +
      locations.map((location) => `  ${location}\n`).join(''),
  );

  const result = spawnSync(
    process.execPath,
    [
      playwrightCli,
      'test',
      ...locations,
      `--repeat-each=${repeatEach}`,
      `--workers=${workers}`,
      '--retries=0',
      // The first failure is the verdict; see the header.
      '--max-failures=1',
      '--reporter=list',
      // Kept apart from the ordinary run's results, which the gate already
      // wrote and CI uploads alongside these.
      '--output=test-results/burn-in',
      ...passthrough,
    ],
    { cwd: repoRoot, env, stdio: 'inherit', windowsHide: true },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  process.exitCode = await runBurnIn(process.argv.slice(2));
}
