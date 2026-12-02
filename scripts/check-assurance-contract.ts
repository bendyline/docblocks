import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { canonicalGateCommand, canonicalGateScripts } from './canonical-gate.js';

type UnknownRecord = Readonly<Record<string, unknown>>;

interface PackageManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, Readonly<{ optional?: boolean }>>>;
  readonly scripts?: Readonly<Record<string, string>>;
}

interface PackageLock {
  readonly packages?: Readonly<Record<string, PackageManifest>>;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readPackage(relativePath: string): Promise<PackageManifest> {
  return JSON.parse(await readFile(path.join(repoRoot, relativePath), 'utf8')) as PackageManifest;
}

async function readPackageLock(): Promise<PackageLock> {
  return JSON.parse(
    await readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'),
  ) as PackageLock;
}

async function workflowCommands(relativePath: string): Promise<readonly string[]> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }
  const commands: string[] = [];
  for (const job of Object.values(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    for (const step of job.steps) {
      if (isRecord(step) && typeof step.run === 'string') commands.push(step.run.trim());
    }
  }
  return commands;
}

async function requirePinnedWorkflowActions(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }
  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    for (const step of job.steps) {
      if (!isRecord(step) || typeof step.uses !== 'string' || step.uses.startsWith('./')) continue;
      if (!/^[^@]+@[0-9a-f]{40}$/u.test(step.uses)) {
        throw new Error(
          `${relativePath}: ${jobName} action must use an immutable 40-character commit SHA: ${step.uses}`,
        );
      }
    }
  }
}

async function requireGovernedNpmBeforeInstalls(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }
  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    for (const [stepIndex, step] of job.steps.entries()) {
      if (!isRecord(step) || typeof step.run !== 'string' || !/\bnpm ci\b/mu.test(step.run)) {
        continue;
      }
      const setupStep = job.steps[stepIndex - 1];
      if (!isRecord(setupStep) || setupStep.uses !== './.github/actions/setup-npm') {
        throw new Error(
          `${relativePath}: ${jobName} must run ./.github/actions/setup-npm immediately before npm ci`,
        );
      }
    }
  }
}

async function requirePrivateStoreReleaseWorkflow(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  const releaseTags = new Set<string>();
  const draftCreatorJobs = new Set<string>();
  const draftAssetUploadJobs = new Set<string>();
  let draftCreatorCount = 0;
  let draftAssetUploadCount = 0;

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    for (const step of job.steps) {
      if (!isRecord(step) || typeof step.uses !== 'string') continue;
      if (step.uses.startsWith('actions/upload-artifact@')) {
        throw new Error(
          `${relativePath}: ${jobName} exposes a directly downloadable workflow artifact`,
        );
      }
      if (!step.uses.startsWith('softprops/action-gh-release@')) continue;
      if (!isRecord(step.with) || step.with.draft !== true) {
        throw new Error(`${relativePath}: every GitHub Release step must set draft: true`);
      }
      if (typeof step.with.tag_name !== 'string') {
        throw new Error(`${relativePath}: every GitHub Release step must use an explicit tag`);
      }
      releaseTags.add(step.with.tag_name);
      if (typeof step.with.files === 'string') {
        draftAssetUploadCount += 1;
        draftAssetUploadJobs.add(jobName);
        if (step.with.fail_on_unmatched_files !== true) {
          throw new Error(`${relativePath}: draft asset uploads must fail when files are missing`);
        }
      } else {
        draftCreatorCount += 1;
        draftCreatorJobs.add(jobName);
        if (step.with.make_latest !== false) {
          throw new Error(
            `${relativePath}: the store draft must explicitly set make_latest: false`,
          );
        }
      }
    }
  }

  // One draft collects every store package: Microsoft Store, Mac App Store,
  // Google Play, App Store (iOS), and the Visual Studio Marketplace.
  const storeBuilders = ['build-msix', 'build-mas', 'build-aab', 'build-ipa', 'build-vsix'];
  if (
    draftCreatorCount !== 1 ||
    draftAssetUploadCount !== storeBuilders.length ||
    releaseTags.size !== 1
  ) {
    throw new Error(
      `${relativePath}: expected one private draft creator and ${storeBuilders.length} uploads using the same tag`,
    );
  }

  if (
    !draftCreatorJobs.has('create-draft-release') ||
    storeBuilders.some((jobName) => !draftAssetUploadJobs.has(jobName))
  ) {
    throw new Error(`${relativePath}: store builders must attach to create-draft-release`);
  }
  for (const jobName of ['create-draft-release', ...storeBuilders]) {
    const job = parsed.jobs[jobName];
    if (!isRecord(job) || !isRecord(job.permissions) || job.permissions.contents !== 'write') {
      throw new Error(`${relativePath}: ${jobName} requires contents: write`);
    }
    if (jobName !== 'create-draft-release') {
      const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
      if (!needs.includes('create-draft-release')) {
        throw new Error(`${relativePath}: ${jobName} must wait for the private draft`);
      }
    }
  }

  // Desktop packages are verified on the runner before they reach the draft.
  // electron-builder appends a BUILD_NUMBER variable to bundle versions
  // (2.7.8.42), which App Store Connect rejects, so no desktop job may export one.
  for (const [jobName, mode] of [
    ['build-msix', 'msix'],
    ['build-mas', 'mas'],
  ] as const) {
    const job = parsed.jobs[jobName];
    const steps = isRecord(job) && Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
    const check = steps.findIndex(
      (step) =>
        typeof step.run === 'string' && step.run.includes(`check-store-packages.ts ${mode}`),
    );
    const upload = steps.findIndex(
      (step) =>
        typeof step.uses === 'string' && step.uses.startsWith('softprops/action-gh-release@'),
    );
    if (check < 0 || check > upload) {
      throw new Error(
        `${relativePath}: ${jobName} must run check-store-packages.ts ${mode} before attaching packages`,
      );
    }
    if (
      [parsed, job, ...steps].some(
        (item) => isRecord(item) && isRecord(item.env) && 'BUILD_NUMBER' in item.env,
      )
    ) {
      throw new Error(`${relativePath}: ${jobName} must not export BUILD_NUMBER`);
    }
  }

  // Store uploads read the verified package back from the draft. They neither
  // check out nor install anything, so store credentials never meet build code.
  for (const [uploader, builder] of [
    ['upload-msix', 'build-msix'],
    ['upload-mas', 'build-mas'],
    ['upload-aab', 'build-aab'],
    ['upload-ipa', 'build-ipa'],
  ] as const) {
    const job = parsed.jobs[uploader];
    if (!isRecord(job) || !Array.isArray(job.steps)) {
      throw new Error(`${relativePath}: ${uploader} is missing`);
    }
    const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
    if (!needs.includes('preflight') || !needs.includes(builder)) {
      throw new Error(`${relativePath}: ${uploader} must wait for preflight and ${builder}`);
    }
    if (
      job.steps.some(
        (step) =>
          isRecord(step) &&
          ((typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@')) ||
            (typeof step.run === 'string' && /\b(npm|npx)\b/u.test(step.run))),
      )
    ) {
      throw new Error(`${relativePath}: ${uploader} must not check out or build the repository`);
    }
  }

  requireDesktopVersionedVsix(relativePath, parsed.jobs, 'build-vsix');

  // The Marketplace credential is minted, never stored: upload-vsix alone may
  // trade a GitHub OIDC token for it. Publishing needs vsce, so this uploader
  // may check out without persisting the token and install the lockfile with
  // install scripts off, but it runs nothing else from npm.
  const vsixUploader = parsed.jobs['upload-vsix'];
  if (!isRecord(vsixUploader) || !Array.isArray(vsixUploader.steps)) {
    throw new Error(`${relativePath}: upload-vsix is missing`);
  }
  const vsixUploaderNeeds = Array.isArray(vsixUploader.needs)
    ? vsixUploader.needs
    : [vsixUploader.needs];
  if (!vsixUploaderNeeds.includes('preflight') || !vsixUploaderNeeds.includes('build-vsix')) {
    throw new Error(`${relativePath}: upload-vsix must wait for preflight and build-vsix`);
  }
  if (!isRecord(vsixUploader.permissions) || vsixUploader.permissions['id-token'] !== 'write') {
    throw new Error(`${relativePath}: upload-vsix needs id-token: write for Trusted Publishing`);
  }
  for (const step of vsixUploader.steps) {
    if (!isRecord(step)) continue;
    if (
      typeof step.uses === 'string' &&
      step.uses.startsWith('actions/checkout@') &&
      (!isRecord(step.with) || step.with['persist-credentials'] !== false)
    ) {
      throw new Error(
        `${relativePath}: upload-vsix must check out with persist-credentials: false`,
      );
    }
    if (typeof step.run !== 'string') continue;
    for (const line of step.run.split('\n')) {
      const command = line.trim();
      if (!/\b(npm|npx)\b/u.test(command)) continue;
      if (
        command === 'npm ci --ignore-scripts' ||
        command.startsWith('npm exec -w docblocks-vscode -- vsce publish --oidc ')
      ) {
        continue;
      }
      throw new Error(
        `${relativePath}: upload-vsix may only run npm ci --ignore-scripts and vsce publish --oidc: ${command}`,
      );
    }
  }
  requireFlightOnlyMicrosoftStoreUpload(relativePath, parsed.jobs);

  const oidcJobs = ['upload-msix', 'upload-vsix'];
  if (isRecord(parsed.permissions) && 'id-token' in parsed.permissions) {
    throw new Error(`${relativePath}: id-token may be granted only to ${oidcJobs.join(' and ')}`);
  }
  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (
      !oidcJobs.includes(jobName) &&
      isRecord(job) &&
      isRecord(job.permissions) &&
      'id-token' in job.permissions
    ) {
      throw new Error(
        `${relativePath}: id-token may be granted only to ${oidcJobs.join(' and ')}, not ${jobName}`,
      );
    }
  }
}

/**
 * Any API update to the public Microsoft Store listing resends its price, and
 * an empty price makes the paid app free without an error. Flight submissions
 * carry no price, so every submission API call must stay under the flight.
 */
function requireFlightOnlyMicrosoftStoreUpload(relativePath: string, jobs: UnknownRecord): void {
  const runScripts = (job: unknown): string =>
    isRecord(job) && Array.isArray(job.steps)
      ? job.steps
          .filter(isRecord)
          .map((step) => (typeof step.run === 'string' ? step.run : ''))
          .join('\n')
      : '';
  for (const [jobName, job] of Object.entries(jobs)) {
    if (jobName !== 'upload-msix' && runScripts(job).includes('manage.devcenter.microsoft.com')) {
      throw new Error(
        `${relativePath}: only upload-msix may call the Microsoft Store submission API, not ${jobName}`,
      );
    }
  }

  const uploader = jobs['upload-msix'];
  if (!isRecord(uploader) || uploader.environment !== 'microsoft-store') {
    throw new Error(
      `${relativePath}: upload-msix must run in the microsoft-store environment its Entra credential names`,
    );
  }
  if (!isRecord(uploader.permissions) || uploader.permissions['id-token'] !== 'write') {
    throw new Error(`${relativePath}: upload-msix needs id-token: write to sign in to Entra`);
  }
  const script = runScripts(uploader);
  const paths = [...script.matchAll(/\bapi (?:GET|POST|PUT|PATCH|DELETE) ["']?([^"'\s)|]+)/gu)].map(
    ([, apiPath]) => apiPath,
  );
  if (paths.length === 0) {
    throw new Error(`${relativePath}: upload-msix makes no recognizable submission API call`);
  }
  for (const apiPath of paths) {
    if (!/^(?:listflights\?|flights$|flights\/\$flight_id(?:\/|$))/u.test(apiPath)) {
      throw new Error(
        `${relativePath}: upload-msix may call only package flight endpoints: ${apiPath}`,
      );
    }
  }
  // The checked `api` helper must be the only place a request URL is built.
  if (
    [...script.matchAll(/\$\{?app\b/gu)].length !== 1 ||
    !script.includes('"$app/$path"') ||
    [...script.matchAll(/\/my\/applications\b/gu)].length !== 1 ||
    /\bpric(?:e|eId|ing)\b/iu.test(script)
  ) {
    throw new Error(
      `${relativePath}: upload-msix must reach the submission API only through its api helper, and must not send a price`,
    );
  }
}

function requireScript(manifest: PackageManifest, name: string, fragment: string): void {
  const value = manifest.scripts?.[name];
  if (!value?.includes(fragment)) {
    throw new Error(`package script ${name} must include ${fragment}`);
  }
}

function requireUnversionedWorkspaceDependency(
  manifest: PackageManifest,
  manifestPath: string,
  dependency: string,
): void {
  if (manifest.dependencies?.[dependency] !== '*') {
    throw new Error(
      `${manifestPath}: ${dependency} must use "*" because this workspace is excluded from semantic-release version updates`,
    );
  }
}

function requireWorkflowScript(
  commands: readonly string[],
  script: string,
  workflow: string,
): void {
  if (!invokesWorkflowScript(commands, script)) {
    throw new Error(`${workflow} does not invoke npm run ${script}`);
  }
}

function invokesWorkflowScript(commands: readonly string[], script: string): boolean {
  const escaped = script.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const invocation = new RegExp(`\\bnpm run ${escaped}(?=\\s|$)`, 'mu');
  return commands.some((command) => invocation.test(command));
}

async function requireCanonicalGatePlaywrightBrowsers(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    const commands = job.steps.flatMap((step) =>
      isRecord(step) && typeof step.run === 'string' ? [step.run.trim()] : [],
    );
    if (!invokesWorkflowScript(commands, 'all')) continue;

    const installCommand = commands.find((command) =>
      /\bnpx playwright install(?=\s|$)/mu.test(command),
    );
    const requiredArguments = ['--with-deps', 'chromium', 'firefox', 'webkit'];
    const missingArguments = requiredArguments.filter(
      (argument) =>
        !installCommand || !new RegExp(`(?:^|\\s)${argument}(?=\\s|$)`, 'mu').test(installCommand),
    );
    if (missingArguments.length > 0) {
      throw new Error(
        `${relativePath}: ${jobName} runs npm run all but its Playwright install is missing ${missingArguments.join(', ')}`,
      );
    }

    const installsCliRendererChromium = commands.some((command) =>
      /\bnpm exec -w @bendyline\/docblocks-cli -- playwright-core install chromium(?=\s|$)/mu.test(
        command,
      ),
    );
    if (!installsCliRendererChromium) {
      throw new Error(
        `${relativePath}: ${jobName} runs npm run all but does not install the CLI renderer's Chromium revision`,
      );
    }
  }
}

/** Commands that build with Gradle, so fetch from Maven Central. */
const GRADLE_BUILD_COMMANDS: readonly RegExp[] = [
  // On ubuntu the gate's mobile:test:available builds the Android app.
  /\bnpm run all(?=\s|$)/mu,
  /\bgradlew\b/mu,
  /\bnpm run mobile:test:android(?=\s|$)/mu,
  /\bnpm run mobile:(?:package|store) -- android\b/mu,
];

/** GitHub-hosted image labels; anything else is a runner of our own. */
const HOSTED_RUNNER = /^(?:ubuntu|macos|windows)-/u;

/**
 * Every Gradle build on a GitHub-hosted runner goes through Google's mirror of
 * Maven Central, which rate limits hosted runners (HTTP 429). The mirror reached
 * CI's gate but not the release gate, so CI passed while a release failed four
 * Gradle attempts in a row on identical code. Runners of our own are exempt:
 * the action's init script would outlive the job there.
 */
async function requireMavenMirrorBeforeGradle(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    const runsOn = job['runs-on'];
    const matrix =
      isRecord(job.strategy) && isRecord(job.strategy.matrix) ? job.strategy.matrix : {};
    const labels =
      typeof runsOn === 'string' && /^\$\{\{\s*matrix\.os\s*\}\}$/u.test(runsOn)
        ? Array.isArray(matrix.os)
          ? matrix.os
          : []
        : [runsOn];
    if (!labels.some((label) => typeof label === 'string' && HOSTED_RUNNER.test(label))) continue;

    const steps: unknown[] = job.steps;
    const gradleStep = steps.findIndex(
      (step) =>
        isRecord(step) &&
        typeof step.run === 'string' &&
        GRADLE_BUILD_COMMANDS.some((command) => command.test(step.run as string)),
    );
    if (gradleStep < 0) continue;
    const mirrorStep = steps.findIndex(
      (step) => isRecord(step) && step.uses === './.github/actions/maven-central-mirror',
    );
    if (mirrorStep < 0 || mirrorStep > gradleStep) {
      throw new Error(
        `${relativePath}: ${jobName} builds with Gradle on a hosted runner without first using ./.github/actions/maven-central-mirror`,
      );
    }
  }
}

/**
 * Every job that runs the canonical gate keeps the E2E evidence of a failure.
 *
 * Release gates rerun CI's suites on code CI already passed, so a failure there
 * is usually a timing race that will not reproduce on demand. A release once
 * stopped on one with nothing but the log line to go on.
 */
async function requireCanonicalGateDiagnostics(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    const gateIndex = job.steps.findIndex(
      (step) =>
        isRecord(step) && typeof step.run === 'string' && invokesWorkflowScript([step.run], 'all'),
    );
    if (gateIndex === -1) continue;
    const uploadsDiagnostics = job.steps.slice(gateIndex + 1).some((step) => {
      if (!isRecord(step) || typeof step.uses !== 'string' || !isRecord(step.with)) return false;
      const uploadPath = step.with.path;
      return (
        step.uses.startsWith('actions/upload-artifact@') &&
        typeof step.if === 'string' &&
        /\b(?:failure|always)\(\)|!cancelled\(\)/u.test(step.if) &&
        typeof uploadPath === 'string' &&
        uploadPath.split(/\s+/u).includes('test-results/')
      );
    });
    if (!uploadsDiagnostics) {
      throw new Error(
        `${relativePath}: ${jobName} runs npm run all but does not upload test-results/ when it fails`,
      );
    }
  }
}

/**
 * Every OS in a job's matrix must have a step that actually runs on it.
 *
 * A step guarded by `if: runner.os == '…'` is skipped, not failed, on any other
 * runner — so adding an OS to a matrix without adding its branch produces a leg
 * that installs, builds, and reports success having tested nothing. The Linux
 * legs need an `xvfb-run` wrapper the others must not have, which is exactly
 * why these jobs branch at all.
 */
async function requireMatrixOsCoverage(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  const runnerOs: Readonly<Record<string, string>> = {
    'ubuntu-24.04': 'Linux',
    'macos-26': 'macOS',
    'macos-15': 'macOS',
    'windows-2025-vs2026': 'Windows',
  };

  /** Whether a step's `if:` lets it run on one runner OS. */
  function runsOn(condition: unknown, os: string): boolean {
    if (condition === undefined) return true;
    if (typeof condition !== 'string') return false;
    const equals = /runner\.os\s*==\s*'([^']+)'/u.exec(condition);
    if (equals) return equals[1] === os;
    const notEquals = /runner\.os\s*!=\s*'([^']+)'/u.exec(condition);
    if (notEquals) return notEquals[1] !== os;
    // An unrecognized expression cannot be reasoned about; treat it as not
    // providing coverage rather than assuming it does.
    return false;
  }

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    const matrixOs =
      isRecord(job.strategy) && isRecord(job.strategy.matrix) ? job.strategy.matrix.os : undefined;
    if (!Array.isArray(matrixOs) || matrixOs.length < 2) continue;

    const testSteps = job.steps.filter(
      (step) =>
        isRecord(step) && typeof step.run === 'string' && /\bnpm run test:/mu.test(step.run),
    );
    if (testSteps.length === 0) continue;

    for (const label of matrixOs) {
      const os = runnerOs[String(label)];
      if (os === undefined) {
        throw new Error(`${relativePath}: ${jobName} uses an unrecognized runner ${String(label)}`);
      }
      const covered = testSteps.some((step) => isRecord(step) && runsOn(step.if, os));
      if (!covered) {
        throw new Error(
          `${relativePath}: ${jobName} includes ${String(label)} in its matrix but no test step runs on ${os}`,
        );
      }
    }
  }
}

/**
 * The extension stays out of semantic-release, so every shipped VSIX (the
 * public desktop release's and the Marketplace's) carries the desktop
 * version, stamped at package time without rewriting the checkout.
 */
function requireDesktopVersionedVsix(
  relativePath: string,
  jobs: UnknownRecord,
  jobName: string,
): void {
  const vscodeJob = jobs[jobName];
  if (!isRecord(vscodeJob) || !Array.isArray(vscodeJob.steps)) {
    throw new Error(`${relativePath}: ${jobName} has no steps`);
  }
  const vscodeCommands = vscodeJob.steps.flatMap((step) =>
    isRecord(step) && typeof step.run === 'string' ? [step.run.trim()] : [],
  );
  const orderedCommands = vscodeCommands.join('\n');
  const buildCore = orderedCommands.indexOf('npm run build:core');
  const buildReact = orderedCommands.indexOf('npm run build:react');
  const packageVscode = orderedCommands.indexOf('npm run package:vsix -w docblocks-vscode');
  if (buildCore < 0 || buildReact <= buildCore || packageVscode <= buildReact) {
    throw new Error(
      `${relativePath}: ${jobName} must build core and React before packaging the extension`,
    );
  }
  const vscodeVersionStep = vscodeJob.steps.find(
    (step) => isRecord(step) && step.name === 'Read release version',
  );
  if (
    !isRecord(vscodeVersionStep) ||
    vscodeVersionStep.id !== 'version' ||
    typeof vscodeVersionStep.run !== 'string' ||
    !vscodeVersionStep.run.includes("require('./packages/desktop/package.json').version") ||
    !vscodeVersionStep.run.includes('GITHUB_OUTPUT')
  ) {
    throw new Error(
      `${relativePath}: ${jobName} must read the authoritative desktop release version`,
    );
  }
  const vscodePackageStep = vscodeJob.steps.find(
    (step) => isRecord(step) && step.name === 'Package VS Code extension',
  );
  if (
    !isRecord(vscodePackageStep) ||
    !isRecord(vscodePackageStep.env) ||
    vscodePackageStep.env.RELEASE_VERSION !== '${{ steps.version.outputs.version }}' ||
    typeof vscodePackageStep.run !== 'string' ||
    !vscodePackageStep.run.includes('npm run package:vsix -w docblocks-vscode') ||
    !vscodePackageStep.run.includes('"$RELEASE_VERSION"') ||
    !vscodePackageStep.run.includes('--no-update-package-json')
  ) {
    throw new Error(
      `${relativePath}: ${jobName} must stamp the desktop version into the VSIX without changing the checkout`,
    );
  }
}

async function requireDesktopReleasePackaging(relativePath: string): Promise<void> {
  const parsed: unknown = yaml.load(await readFile(path.join(repoRoot, relativePath), 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) {
    throw new Error(`${relativePath}: workflow has no jobs map`);
  }

  const qualityJob = parsed.jobs.quality;
  if (!isRecord(qualityJob) || !Array.isArray(qualityJob.steps)) {
    throw new Error(`${relativePath}: quality has no steps`);
  }
  const auditEvidenceStep = qualityJob.steps.find(
    (step) => isRecord(step) && step.name === 'Retain dependency audit evidence',
  );
  if (
    !isRecord(auditEvidenceStep) ||
    typeof auditEvidenceStep.uses !== 'string' ||
    !auditEvidenceStep.uses.startsWith('actions/upload-artifact@') ||
    !isRecord(auditEvidenceStep.with) ||
    auditEvidenceStep.with.path !== 'reports/dependency-audit/' ||
    auditEvidenceStep.with['if-no-files-found'] !== 'error' ||
    auditEvidenceStep.with['retention-days'] !== 90
  ) {
    throw new Error(
      `${relativePath}: quality must retain complete dependency audit evidence for 90 days`,
    );
  }

  requireDesktopVersionedVsix(relativePath, parsed.jobs, 'build-vscode-vsix');

  const windowsJob = parsed.jobs['build-windows'];
  if (!isRecord(windowsJob) || !Array.isArray(windowsJob.steps)) {
    throw new Error(`${relativePath}: build-windows has no steps`);
  }
  const windowsPackageStep = windowsJob.steps.find(
    (step) => isRecord(step) && step.name === 'Build + package desktop (Windows)',
  );
  if (
    !isRecord(windowsPackageStep) ||
    windowsPackageStep['working-directory'] !== 'packages/desktop' ||
    typeof windowsPackageStep.run !== 'string' ||
    !windowsPackageStep.run.includes('electron-builder --win --publish never')
  ) {
    throw new Error(`${relativePath}: build-windows has no package step`);
  }
  const windowsVerifyStep = windowsJob.steps.find(
    (step) => isRecord(step) && step.name === 'Verify Windows signature (fail if unsigned)',
  );
  if (!isRecord(windowsVerifyStep) || typeof windowsVerifyStep.run !== 'string') {
    throw new Error(`${relativePath}: build-windows has no signature verification step`);
  }
  for (const requiredFragment of [
    "@('x64', 'arm64')",
    'Get-ChildItem packages/desktop/dist/artifacts/*.exe',
    'foreach ($installer in $installers)',
  ]) {
    if (!windowsVerifyStep.run.includes(requiredFragment)) {
      throw new Error(
        `${relativePath}: build-windows signature verification is missing ${requiredFragment}`,
      );
    }
  }

  const windowsUpdaterStepIndex = windowsJob.steps.findIndex(
    (step) => isRecord(step) && step.name === 'Prepare Windows updater manifest',
  );
  const windowsUploadStepIndex = windowsJob.steps.findIndex(
    (step) => isRecord(step) && step.name === 'Upload Windows artifacts',
  );
  const windowsUpdaterStep = windowsJob.steps[windowsUpdaterStepIndex];
  if (
    windowsUpdaterStepIndex <= windowsJob.steps.indexOf(windowsVerifyStep) ||
    windowsUploadStepIndex <= windowsUpdaterStepIndex ||
    !isRecord(windowsUpdaterStep) ||
    typeof windowsUpdaterStep.run !== 'string' ||
    !windowsUpdaterStep.run.includes('npm run prepare:windows-updater -w docblocks-desktop')
  ) {
    throw new Error(
      relativePath +
        ': build-windows must normalize updater metadata after signing and before upload',
    );
  }
  // Installed apps ask each release for their architecture's manifest. 2.7.14
  // and earlier read only latest.yml, and a release without it strands them.
  const windowsUploadStep = windowsJob.steps[windowsUploadStepIndex];
  for (const manifest of ['latest.yml', 'latest-win-x64.yml', 'latest-win-arm64.yml']) {
    if (
      !isRecord(windowsUploadStep) ||
      !isRecord(windowsUploadStep.with) ||
      typeof windowsUploadStep.with.path !== 'string' ||
      !windowsUploadStep.with.path.includes(`/${manifest}`)
    ) {
      throw new Error(
        `${relativePath}: build-windows must upload the ${manifest} updater manifest`,
      );
    }
  }
  const linuxJob = parsed.jobs['build-linux'];
  if (!isRecord(linuxJob) || !Array.isArray(linuxJob.steps)) {
    throw new Error(`${relativePath}: build-linux has no steps`);
  }
  const linuxPackageStep = linuxJob.steps.find(
    (step) => isRecord(step) && step.name === 'Build + package desktop (Linux)',
  );
  const linuxX64Command = 'npm run package:linux:x64 -- --publish never';
  const linuxArm64Command = 'npm run package:linux:arm64 -- --publish never';
  if (
    !isRecord(linuxPackageStep) ||
    linuxPackageStep['working-directory'] !== 'packages/desktop' ||
    typeof linuxPackageStep.run !== 'string' ||
    linuxPackageStep.run.indexOf(linuxX64Command) < 0 ||
    linuxPackageStep.run.indexOf(linuxArm64Command) <= linuxPackageStep.run.indexOf(linuxX64Command)
  ) {
    throw new Error(
      `${relativePath}: build-linux must package x64 and then arm64 in separate processes`,
    );
  }
  const linuxVerifyStep = linuxJob.steps.find(
    (step) => isRecord(step) && step.name === 'Verify Linux architecture artifacts',
  );
  if (!isRecord(linuxVerifyStep) || typeof linuxVerifyStep.run !== 'string') {
    throw new Error(`${relativePath}: build-linux has no artifact verification step`);
  }
  for (const requiredFragment of [
    '*-linux-x86_64.AppImage',
    '*-linux-arm64.AppImage',
    '*-linux-amd64.deb',
    '*-linux-arm64.deb',
    'latest-linux-arm64.yml',
  ]) {
    if (!linuxVerifyStep.run.includes(requiredFragment)) {
      throw new Error(
        `${relativePath}: build-linux artifact verification is missing ${requiredFragment}`,
      );
    }
  }
  const linuxUploadStepIndex = linuxJob.steps.findIndex(
    (step) => isRecord(step) && step.name === 'Upload Linux artifacts',
  );
  const linuxUploadStep = linuxJob.steps[linuxUploadStepIndex];
  if (
    !isRecord(linuxUploadStep) ||
    !isRecord(linuxUploadStep.with) ||
    typeof linuxUploadStep.with.path !== 'string' ||
    !linuxUploadStep.with.path.includes('latest-linux-arm64.yml')
  ) {
    throw new Error(`${relativePath}: build-linux must upload the arm64 updater manifest`);
  }

  // electron-builder generates the AppImage desktop entry, so only the packaged
  // bytes can prove the Chromium sandbox survived. Inspect them after packaging
  // and before the assets leave the job.
  const linuxLauncherStepIndex = linuxJob.steps.findIndex(
    (step) =>
      isRecord(step) &&
      typeof step.run === 'string' &&
      /\bnpm run check:linux-launchers(?=\s|$)/mu.test(step.run),
  );
  if (
    linuxLauncherStepIndex < 0 ||
    linuxLauncherStepIndex <= linuxJob.steps.indexOf(linuxPackageStep) ||
    linuxLauncherStepIndex >= linuxUploadStepIndex
  ) {
    throw new Error(
      `${relativePath}: build-linux must verify packaged launcher sandboxing after packaging and before upload`,
    );
  }
  const linuxLauncherStep = linuxJob.steps[linuxLauncherStepIndex];
  if (
    !isRecord(linuxLauncherStep) ||
    typeof linuxLauncherStep.run !== 'string' ||
    !linuxLauncherStep.run.includes('squashfs-tools')
  ) {
    throw new Error(
      `${relativePath}: build-linux must install squashfs-tools so the AppImage check cannot silently fall back`,
    );
  }

  const macJob = parsed.jobs['build-macos'];
  if (!isRecord(macJob) || macJob['runs-on'] !== 'macos-15' || !Array.isArray(macJob.steps)) {
    throw new Error(`${relativePath}: build-macos must stay pinned to macos-15`);
  }
  const macPackageStep = macJob.steps.find(
    (step) => isRecord(step) && step.name === 'Build + package desktop (macOS)',
  );
  if (
    !isRecord(macPackageStep) ||
    macPackageStep['working-directory'] !== 'packages/desktop' ||
    typeof macPackageStep.run !== 'string'
  ) {
    throw new Error(`${relativePath}: build-macos has no package step`);
  }
  for (const requiredFragment of [
    'electron-builder --mac --publish never',
    'max_attempts=3',
    'A timestamp was expected but was not found.',
    'rm -rf dist/artifacts',
  ]) {
    if (!macPackageStep.run.includes(requiredFragment)) {
      throw new Error(`${relativePath}: build-macos package step is missing ${requiredFragment}`);
    }
  }

  const releaseJob = parsed.jobs.release;
  if (!isRecord(releaseJob) || !Array.isArray(releaseJob.steps)) {
    throw new Error(`${relativePath}: release has no steps`);
  }
  const downloadStep = releaseJob.steps.find(
    (step) => isRecord(step) && step.name === 'Download all artifacts',
  );
  if (
    !isRecord(downloadStep) ||
    !isRecord(downloadStep.with) ||
    downloadStep.with.pattern !== '*-artifacts'
  ) {
    throw new Error(
      `${relativePath}: release must keep private audit evidence out of public assets`,
    );
  }
  const githubReleaseStep = releaseJob.steps.find(
    (step) => isRecord(step) && step.name === 'Create GitHub Release',
  );
  if (
    !isRecord(githubReleaseStep) ||
    !isRecord(githubReleaseStep.with) ||
    githubReleaseStep.with.target_commitish !== '${{ github.sha }}'
  ) {
    throw new Error(
      `${relativePath}: the desktop GitHub Release must target the immutable workflow SHA`,
    );
  }
}

async function main(): Promise<void> {
  const rootPackage = await readPackage('package.json');
  const expectedGate = [
    'npm run check:dependency-governance',
    'npm run check:dependency-audit',
    'npm run build',
    'npm run bundle:size',
    'npm run check:site-precache',
    'npm run check:site-fonts',
    'npm run mobile:check',
    'npm run check:desktop-config',
    'npm run check:vscode-package',
    'npm run check:notices',
    'npm run check:assurance',
    'npm run lint',
    'npm run format:check',
    'npm run typecheck',
    'npm run check:packages',
    'npm run coverage:critical',
    'npm test',
    'npm run mobile:test:available',
    'npm run test:e2e:burn-in',
    'npm run test:e2e:all',
  ];
  if (rootPackage.scripts?.all !== 'tsx scripts/run-canonical-gate.ts') {
    throw new Error(
      'root all script must invoke the canonical gate through scripts/run-canonical-gate.ts',
    );
  }
  const actualGate = canonicalGateScripts.map(canonicalGateCommand);
  if (JSON.stringify(actualGate) !== JSON.stringify(expectedGate)) {
    throw new Error(
      `canonical gate drifted\nexpected: ${expectedGate.join(' && ')}\nactual:   ${actualGate.join(' && ')}`,
    );
  }
  for (const requiredSuite of [
    'test:e2e',
    'test:e2e:browsers',
    'test:e2e:offline',
    'test:e2e:vscode',
    'test:e2e:vscode:desktop',
    'test:e2e:desktop',
    'test:e2e:desktop:packaged',
  ]) {
    requireScript(rootPackage, 'test:e2e:all', `npm run ${requiredSuite}`);
  }

  const vscodePackage = await readPackage('packages/vscode/package.json');
  requireScript(rootPackage, 'check:vscode-package', 'check:package-contents -w docblocks-vscode');
  requireScript(vscodePackage, 'package:vsix', 'npm run check:package-contents');
  requireScript(vscodePackage, 'check:package-contents', 'check-vscode-package-contents.ts');
  requireScript(vscodePackage, 'typecheck', 'typecheck:extension');
  requireScript(vscodePackage, 'typecheck', 'typecheck:webview');
  requireScript(vscodePackage, 'typecheck', 'typecheck:desktop-e2e');
  requireScript(vscodePackage, 'test:e2e:desktop-host', 'desktop-e2e/run.ts');
  requireScript(rootPackage, 'coverage:critical', 'coverage:desktop-critical');
  requireScript(rootPackage, 'coverage:critical', 'coverage:core-critical');
  for (const dependency of ['@bendyline/docblocks', '@bendyline/docblocks-react']) {
    requireUnversionedWorkspaceDependency(
      vscodePackage,
      'packages/vscode/package.json',
      dependency,
    );
  }

  const desktopPackage = await readPackage('packages/desktop/package.json');
  requireScript(desktopPackage, 'typecheck', 'tsconfig.e2e.json');
  requireScript(desktopPackage, 'test:e2e:packaged', 'dist:dir');
  requireScript(desktopPackage, 'test:e2e:packaged:only', 'playwright.packaged.config.ts');
  requireScript(desktopPackage, 'dist:dir', '-c.mac.hardenedRuntime=false');
  // Only the smoke package may carry the automation stamp (main/automation-hooks.ts).
  requireScript(desktopPackage, 'dist:dir', '-c.extraMetadata.docblocksAutomationHooks=true');
  requireScript(desktopPackage, 'dist:linux', 'npm run package:linux:x64');
  requireScript(desktopPackage, 'dist:linux', 'npm run package:linux:arm64');
  requireScript(rootPackage, 'check:linux-launchers', '-w docblocks-desktop');
  requireScript(desktopPackage, 'check:linux-launchers', 'check-linux-launchers.ts');
  requireScript(desktopPackage, 'package:linux:x64', 'electron-builder --linux AppImage deb --x64');
  requireScript(
    desktopPackage,
    'package:linux:arm64',
    'electron-builder --linux AppImage deb --arm64',
  );

  const reactPackage = await readPackage('packages/react/package.json');
  const sitePackage = await readPackage('packages/site/package.json');
  const packageLock = await readPackageLock();
  const expectedMonacoVersion = '0.50.0';
  if (reactPackage.peerDependencies?.['monaco-editor'] !== undefined) {
    throw new Error('packages/react must leave Monaco peer ownership to Squisq');
  }
  const lockedSquisqEditor = packageLock.packages?.['node_modules/@bendyline/squisq-editor-react'];
  if (
    lockedSquisqEditor?.peerDependencies?.['monaco-editor'] !== `~${expectedMonacoVersion}` ||
    lockedSquisqEditor.peerDependenciesMeta?.['monaco-editor']?.optional === true
  ) {
    throw new Error(
      `package-lock.json must resolve @bendyline/squisq-editor-react with a required monaco-editor ~${expectedMonacoVersion} peer`,
    );
  }
  for (const [manifestPath, manifest] of [
    ['package.json', rootPackage],
    ['packages/react/package.json', reactPackage],
    ['packages/site/package.json', sitePackage],
    ['packages/desktop/package.json', desktopPackage],
    ['packages/vscode/package.json', vscodePackage],
  ] as const) {
    const declaredVersion =
      manifest.dependencies?.['monaco-editor'] ?? manifest.devDependencies?.['monaco-editor'];
    if (declaredVersion !== expectedMonacoVersion) {
      throw new Error(`${manifestPath}: monaco-editor must be ${expectedMonacoVersion}`);
    }
  }

  const workflowRequirements: Readonly<Record<string, readonly string[]>> = {
    // `all` runs every suite on ubuntu (test:e2e:all is pinned above); the
    // rest are the macOS and Windows legs, which nothing else covers.
    '.github/workflows/ci.yml': [
      'all',
      'test:e2e:desktop',
      'test:e2e:packaged:only',
      'test:e2e:vscode:desktop',
    ],
    '.github/workflows/mobile-native.yml': [
      'mobile:test:ios',
      'mobile:test:android',
      'mobile:test:android:device',
      'mobile:test:android:editor',
      'mobile:test:android:ai',
      'mobile:package',
    ],
    '.github/workflows/publish.yml': ['all'],
    '.github/workflows/desktop-release.yml': ['all'],
    // The iOS store job runs the Swift suite that the Linux gate cannot.
    '.github/workflows/store-release.yml': ['all', 'mobile:test:ios', 'mobile:store'],
  };
  for (const [workflow, requirements] of Object.entries(workflowRequirements)) {
    const commands = await workflowCommands(workflow);
    for (const requirement of requirements) {
      requireWorkflowScript(commands, requirement, workflow);
    }
    await requirePinnedWorkflowActions(workflow);
    await requireGovernedNpmBeforeInstalls(workflow);
    await requireCanonicalGatePlaywrightBrowsers(workflow);
    await requireMavenMirrorBeforeGradle(workflow);
    await requireMatrixOsCoverage(workflow);
    // The store workflow is private and may expose no downloadable artifact
    // (requirePrivateStoreReleaseWorkflow); its gate output stays in the log.
    if (workflow !== '.github/workflows/store-release.yml') {
      await requireCanonicalGateDiagnostics(workflow);
    }
  }
  const npmSetupAction = await readFile(
    path.join(repoRoot, '.github/actions/setup-npm/action.yml'),
    'utf8',
  );
  if (!npmSetupAction.includes('npm install --global npm@11.19.1')) {
    throw new Error('governed npm setup action must install exact npm@11.19.1');
  }
  await requirePrivateStoreReleaseWorkflow('.github/workflows/store-release.yml');
  await requireDesktopReleasePackaging('.github/workflows/desktop-release.yml');

  const bundleCheck = await readFile(path.join(repoRoot, 'scripts/check-bundle-size.ts'), 'utf8');
  for (const requiredBudget of [
    'VS Code webview',
    'standalone editor source',
    'TypeScript worker',
    'aggregateBudget',
  ]) {
    if (!bundleCheck.includes(requiredBudget)) {
      throw new Error(`VS Code bundle assurance is missing ${requiredBudget}`);
    }
  }

  process.stdout.write(
    'Canonical all-tests gate, release workflows, E2E matrix, and shipped bundles agree.\n',
  );
}

await main();
