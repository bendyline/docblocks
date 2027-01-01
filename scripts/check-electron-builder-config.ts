/**
 * Validates packages/desktop/electron-builder.yml against the schema that the
 * installed electron-builder (app-builder-lib) ships and checks load-bearing
 * project policy such as the release architecture matrix. Catches unknown or
 * misplaced options (e.g. signtool keys that moved under `signtoolOptions` in
 * electron-builder 26) at `npm run all` time instead of during a release job.
 *
 * This does not perform packaging, so missing host tools, signing errors, and
 * similar artifact-time failures still surface in packaging jobs.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import yaml from 'js-yaml';
import { desktopDependencyExclusions } from './desktop-runtime-policy.js';
import nativePlatformPolicy from '../packages/desktop/native-platform-policy.json';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(repoRoot, 'packages/desktop/electron-builder.yml');
const desktopManifestPath = path.join(repoRoot, 'packages/desktop/package.json');
const mainPath = path.join(repoRoot, 'packages/desktop/dist/main/main.cjs');
const preloadPath = path.join(repoRoot, 'packages/desktop/dist/preload/preload.cjs');

const config = yaml.load(readFileSync(configPath, 'utf8'));
// app-builder-lib is present because electron-builder depends on it; its
// scheme.json is the same schema electron-builder validates against at runtime.
const schema = JSON.parse(readFileSync(require.resolve('app-builder-lib/scheme.json'), 'utf8'));

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

if (!validate(config)) {
  process.stderr.write(`electron-builder.yml failed schema validation:\n`);
  for (const error of validate.errors ?? []) {
    const where = error.instancePath || '(root)';
    const extra =
      error.keyword === 'additionalProperties' && error.params.additionalProperty
        ? ` ('${String(error.params.additionalProperty)}')`
        : '';
    process.stderr.write(`  ${where} ${error.message}${extra}\n`);
  }
  process.exit(1);
}

process.stdout.write('electron-builder.yml: schema OK\n');

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failConfigPolicy(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function requireValidUnsignedMacFuseSignature(): void {
  if (!isRecord(config) || !isRecord(config.electronFuses)) {
    failConfigPolicy('electron-builder.yml must configure Electron fuses.');
  }
  if (config.electronFuses.resetAdHocDarwinSignature !== true) {
    failConfigPolicy(
      'electron-builder.yml must reset the ad-hoc macOS signature after flipping Electron fuses.',
    );
  }

  process.stdout.write('electron-builder.yml: unsigned macOS fuse signature reset OK\n');
}

requireValidUnsignedMacFuseSignature();

// DocBlocks must never make the OS credential store prompt. Cookie encryption
// is the one Chromium feature that would read a keychain key on every launch.
function requireNoKeychainCookieEncryption(): void {
  if (!isRecord(config) || !isRecord(config.electronFuses)) {
    failConfigPolicy('electron-builder.yml must configure Electron fuses.');
  }
  if (config.electronFuses.enableCookieEncryption !== false) {
    failConfigPolicy(
      'electron-builder.yml must set enableCookieEncryption: false; DocBlocks keeps nothing in cookies and must not use the keychain.',
    );
  }

  process.stdout.write('electron-builder.yml: cookie encryption (keychain) off OK\n');
}

requireNoKeychainCookieEncryption();

function requireLegalResources(): void {
  if (!isRecord(config) || !Array.isArray(config.extraResources)) {
    failConfigPolicy('electron-builder.yml must copy distribution legal notices.');
  }
  const noticesSource = 'THIRD_PARTY_NOTICES.txt';
  const noticesDestination = 'THIRD_PARTY_NOTICES.txt';
  const noticesConfigured = config.extraResources.some(
    (entry) => isRecord(entry) && entry.from === noticesSource && entry.to === noticesDestination,
  );
  if (!noticesConfigured) {
    failConfigPolicy(`electron-builder.yml must copy ${noticesSource} to ${noticesDestination}.`);
  }
  if (!existsSync(path.resolve(path.dirname(configPath), noticesSource))) {
    failConfigPolicy(`Desktop legal resource is missing: ${noticesSource}.`);
  }

  const electronLicenseHook = 'scripts/copy-electron-licenses.cjs';
  if (config.afterExtract !== electronLicenseHook) {
    failConfigPolicy(
      `electron-builder.yml must copy extracted Electron legal files with ${electronLicenseHook}.`,
    );
  }
  if (!existsSync(path.resolve(path.dirname(configPath), electronLicenseHook))) {
    failConfigPolicy(`Desktop Electron license hook is missing: ${electronLicenseHook}.`);
  }

  process.stdout.write('electron-builder.yml: distribution legal notices configured OK\n');
}

requireLegalResources();

/**
 * Semantic search ships its embedding model inside the app: staged and
 * digest-checked by beforePack (stage-gezel-native.cjs calls
 * stage-embedding-model.cjs), copied as read-only resources, and pinned to
 * the very Gezel profile whose vectors the index stores.
 */
function requireBundledEmbeddingModel(): void {
  if (
    !isRecord(config) ||
    !Array.isArray(config.extraResources) ||
    !config.extraResources.some(
      (entry) =>
        isRecord(entry) && entry.from === 'dist/embedding-model' && entry.to === 'embedding-model',
    )
  ) {
    failConfigPolicy(
      'Desktop packaging must copy the semantic search model (dist/embedding-model) to resources/embedding-model.',
    );
  }
  const stager = readFileSync(
    path.join(repoRoot, 'packages/desktop/scripts/stage-gezel-native.cjs'),
    'utf8',
  );
  if (!stager.includes("require('./stage-embedding-model.cjs')")) {
    failConfigPolicy('beforePack must stage the semantic search model.');
  }
  const model = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/desktop/embedding-model.json'), 'utf8'),
  ) as {
    profileId: string;
    repo: string;
    revision: string;
    files: Array<{ path: string; sha256: string; unversioned?: boolean }>;
  };
  // The pins must be the Gezel profile's own: other bytes are another vector space.
  // ESM only, so resolved as an import (its exports carry no `require` condition).
  const profileSource = readFileSync(
    fileURLToPath(import.meta.resolve('@bendyline/gezel-knowledge')),
    'utf8',
  );
  const profileStart = profileSource.indexOf(`id: "${model.profileId}"`);
  const profile =
    profileStart === -1 ? '' : profileSource.slice(profileStart, profileStart + 1_000);
  const onnx = model.files.find((file) => file.path.endsWith('.onnx'));
  const tokenizer = model.files.find((file) => file.path === 'tokenizer.json');
  if (
    !profile.includes(`repo: "${model.repo}"`) ||
    !profile.includes(`revision: "${model.revision}"`) ||
    !onnx ||
    !profile.includes(`sha256:${onnx.sha256}`) ||
    !tokenizer ||
    !profile.includes(`sha256:${tokenizer.sha256}`)
  ) {
    failConfigPolicy(
      `packages/desktop/embedding-model.json no longer matches Gezel's ${model.profileId} profile.`,
    );
  }
  if (existsSync(mainPath)) {
    const utility = path.join(path.dirname(mainPath), 'embedding-utility.cjs');
    if (!existsSync(utility)) {
      failConfigPolicy(`The semantic search utility is missing from the main build: ${utility}.`);
    }
  }
  process.stdout.write('electron-builder.yml: bundled embedding model configured OK\n');
}

requireBundledEmbeddingModel();

function requireBundledGezelEngines(): void {
  if (!isRecord(config) || config.beforePack !== 'scripts/stage-gezel-native.cjs') {
    failConfigPolicy("Desktop packaging must stage the Gezel service's pinned native engines.");
  }
  if (
    !Array.isArray(config.extraResources) ||
    !config.extraResources.some(
      (entry) =>
        isRecord(entry) &&
        entry.from === 'dist/gezel-native/${os}-${arch}' &&
        entry.to === 'gezel-native',
    )
  ) {
    failConfigPolicy(
      'Desktop packaging must copy Gezel engines outside app.asar for the target architecture.',
    );
  }
  if (
    !isRecord(config.mac) ||
    !Array.isArray(config.mac.signIgnore) ||
    !config.mac.signIgnore.includes('/Contents/Resources/gezel-native/')
  ) {
    failConfigPolicy('Desktop signing must preserve the pinned Gezel native release signatures.');
  }
  if (
    config.afterPack !== 'scripts/after-pack.cjs' ||
    !isRecord(config.mas) ||
    !Array.isArray(config.mas.signIgnore) ||
    !config.mas.signIgnore.includes('/Contents/Resources/gezel-native/') ||
    !config.mas.signIgnore.includes(
      '/Contents/Helpers/(gezel-apple-fm|gezel-llama-server|gezel-sd-server)$',
    ) ||
    !config.mas.signIgnore.includes('/Contents/(Frameworks|Helpers)/[^/]+\\.(dylib|so)$')
  ) {
    failConfigPolicy(
      'MAS signing must authenticate, sandbox-sign and pin native engines before sealing the app.',
    );
  }
  const { scripts } = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/desktop/package.json'), 'utf8'),
  ) as { scripts: Record<string, string> };
  for (const name of ['dist:mas', 'dist:mas:dev']) {
    if (!scripts[name]?.includes('-c.electronFuses.resetAdHocDarwinSignature=false')) {
      failConfigPolicy(
        `${name} must not reset ad-hoc signatures: it would overwrite the signed Gezel engines.`,
      );
    }
  }
  const entitlements = readFileSync(
    path.join(repoRoot, 'packages/desktop/entitlements.mas.plist'),
    'utf8',
  );
  if (!/<key>com\.apple\.security\.network\.server<\/key>\s*<true\s*\/>/u.test(entitlements)) {
    failConfigPolicy('MAS must permit bundled inference engines to listen on loopback.');
  }
  // The sandbox refuses printing without it ("This application does not
  // support printing") rather than showing the print dialog.
  if (!/<key>com\.apple\.security\.print<\/key>\s*<true\s*\/>/u.test(entitlements)) {
    failConfigPolicy('MAS must grant com.apple.security.print for the print dialog.');
  }
  if (
    !isRecord(config.mas.extendInfo) ||
    config.mas.extendInfo.ITSAppUsesNonExemptEncryption !== false
  ) {
    failConfigPolicy('MAS must declare its exempt encryption use for App Store Connect.');
  }
  process.stdout.write(
    'electron-builder.yml: bundled Gezel engines and signature preservation OK\n',
  );
}

requireBundledGezelEngines();

/**
 * The Mac app collects the versions iCloud sets aside through a small native
 * helper built from this repo. It must be staged before packaging, sit where
 * macOS expects nested programs, and be signed by the app's own signing pass
 * (never listed in signIgnore), which is what sandboxes it in the store build.
 */
function requireBundledCloudHelper(): void {
  const stager = readFileSync(
    path.join(repoRoot, 'packages/desktop/scripts/stage-gezel-native.cjs'),
    'utf8',
  );
  if (!stager.includes("require('./stage-cloud-helper.cjs')")) {
    failConfigPolicy('beforePack must build and stage the iCloud helper for macOS.');
  }
  if (
    !isRecord(config) ||
    !isRecord(config.mac) ||
    !Array.isArray(config.mac.extraFiles) ||
    !config.mac.extraFiles.some(
      (entry) => isRecord(entry) && entry.from === 'dist/cloud-helper' && entry.to === 'Helpers',
    )
  ) {
    failConfigPolicy('Mac packaging must copy the iCloud helper into Contents/Helpers.');
  }
  for (const target of ['mac', 'mas'] as const) {
    const section = config[target];
    const ignored =
      isRecord(section) && Array.isArray(section.signIgnore) ? section.signIgnore : [];
    for (const pattern of ignored) {
      if (
        typeof pattern === 'string' &&
        new RegExp(pattern).test('/Contents/Helpers/docblocks-cloud-helper')
      ) {
        failConfigPolicy(`${target}.signIgnore must not exclude the iCloud helper from signing.`);
      }
    }
  }
  process.stdout.write('electron-builder.yml: iCloud helper configured OK\n');
}

requireBundledCloudHelper();

function requireNativePlatformContract(): void {
  if (
    !isRecord(config) ||
    !isRecord(config.mac) ||
    config.mac.minimumSystemVersion !== nativePlatformPolicy.macEditorMinimum ||
    !isRecord(config.linux) ||
    typeof config.linux.description !== 'string' ||
    !config.linux.description.includes(`glibc ${nativePlatformPolicy.linuxNativeGlibcMinimum}`)
  ) {
    failConfigPolicy(
      'Desktop package metadata must declare the editor baseline and optional native feature requirements.',
    );
  }
  process.stdout.write('electron-builder.yml: native feature OS contract OK\n');
}

requireNativePlatformContract();

function requireTargetArchitectures(
  platformName: 'win' | 'mac' | 'linux',
  targetName: string,
  expectedArchitectures: readonly string[],
): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }
  const platform = config[platformName];
  if (!isRecord(platform) || !Array.isArray(platform.target)) {
    failConfigPolicy(`electron-builder.yml ${platformName}.target must be a target list.`);
  }
  const target = platform.target.find(
    (candidate) => isRecord(candidate) && candidate.target === targetName,
  );
  if (!isRecord(target) || !Array.isArray(target.arch)) {
    failConfigPolicy(
      `electron-builder.yml ${platformName} target ${targetName} must declare architectures.`,
    );
  }
  const architectures = target.arch;
  if (
    architectures.length !== expectedArchitectures.length ||
    architectures.some((architecture, index) => architecture !== expectedArchitectures[index])
  ) {
    failConfigPolicy(
      `electron-builder.yml ${platformName} target ${targetName} must build ${expectedArchitectures.join(', ')}.`,
    );
  }
}

function requireInstallerLicenseParagraphs(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }
  const nsis = config.nsis;
  if (!isRecord(nsis) || typeof nsis.license !== 'string') {
    failConfigPolicy('electron-builder.yml nsis.license must name the installer license file.');
  }

  const licensePath = path.resolve(path.dirname(configPath), nsis.license);
  if (!existsSync(licensePath)) {
    failConfigPolicy(`NSIS installer license is missing at ${licensePath}.`);
  }

  const licenseParagraphs = readFileSync(licensePath, 'utf8')
    .replace(/\r\n/gu, '\n')
    .trim()
    .split(/\n[\t ]*\n/gu);
  if (licenseParagraphs.some((paragraph) => paragraph.includes('\n'))) {
    failConfigPolicy(
      'NSIS installer license paragraphs must not contain hard line breaks; the setup control wraps them to its available width.',
    );
  }

  process.stdout.write('NSIS installer license: fluid paragraph wrapping OK\n');
}

requireInstallerLicenseParagraphs();

function requireWindowsUserDataRetention(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }
  const nsis = config.nsis;
  if (!isRecord(nsis)) {
    failConfigPolicy('electron-builder.yml nsis options must be configured.');
  }
  if (nsis.deleteAppDataOnUninstall === true) {
    failConfigPolicy('NSIS uninstall must retain DocBlocks user data.');
  }
  if (typeof nsis.include === 'string') {
    const includePath = path.resolve(path.dirname(configPath), nsis.include);
    if (!existsSync(includePath)) {
      failConfigPolicy(`NSIS include is missing at ${includePath}.`);
    }
    const includeSource = readFileSync(includePath, 'utf8');
    if (/!macro\s+customUnInstall(?:Section)?\b/u.test(includeSource)) {
      failConfigPolicy(
        'NSIS custom uninstall hooks are forbidden because uninstall must retain DocBlocks user data.',
      );
    }
  }

  process.stdout.write('NSIS uninstall: DocBlocks user data retained\n');
}

requireWindowsUserDataRetention();

function isPngOfSize(file: string, width: number, height: number): boolean {
  const png = readFileSync(file);
  return (
    png.length >= 24 &&
    png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
    png.readUInt32BE(16) === width &&
    png.readUInt32BE(20) === height
  );
}

function copiesResource(resources: unknown, from: string, to: string): boolean {
  return (
    Array.isArray(resources) &&
    resources.some((resource) => isRecord(resource) && resource.from === from && resource.to === to)
  );
}

function requireLinuxIcons(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }
  const linux = config.linux;
  if (!isRecord(linux) || linux.icon !== 'icons') {
    failConfigPolicy('electron-builder.yml linux.icon must use the freedesktop icon set.');
  }

  const directories = config.directories;
  if (!isRecord(directories) || typeof directories.buildResources !== 'string') {
    failConfigPolicy('electron-builder.yml directories.buildResources must be configured.');
  }
  const linuxIconDirectory = path.resolve(
    path.dirname(configPath),
    directories.buildResources,
    linux.icon,
  );
  const requiredSizes = [16, 32, 48, 64, 128, 256, 512];
  for (const size of requiredSizes) {
    const iconPath = path.join(linuxIconDirectory, `${size}x${size}.png`);
    if (!existsSync(iconPath)) {
      failConfigPolicy(`Linux icon set is missing ${iconPath}.`);
    }
    if (!isPngOfSize(iconPath, size, size)) {
      failConfigPolicy(`Linux icon ${iconPath} must be a ${size}x${size} PNG.`);
    }
  }

  if (!copiesResource(linux.extraResources, 'resources/icon.png', 'resources/icon.png')) {
    failConfigPolicy('electron-builder.yml must copy the Linux runtime icon into resources.');
  }

  process.stdout.write('electron-builder.yml: Linux launcher + runtime icons OK\n');
}

requireLinuxIcons();

/**
 * macOS 26+ shrinks an .icns-only app icon onto a gray plate, so the bundle
 * must name the Icon Composer icon compiled into Assets.car. The menu bar
 * extra needs its @1x/@2x template image at runtime.
 */
function requireMacIcons(): void {
  if (!isRecord(config) || !isRecord(config.mac)) {
    failConfigPolicy('electron-builder.yml must contain a mac configuration.');
  }
  const mac = config.mac;
  const resourcesDirectory = path.join(repoRoot, 'packages/desktop/resources');

  if (!isRecord(mac.extendInfo) || mac.extendInfo.CFBundleIconName !== 'icon') {
    failConfigPolicy(
      'electron-builder.yml mac.extendInfo.CFBundleIconName must name the Icon Composer icon "icon".',
    );
  }
  if (!existsSync(path.join(resourcesDirectory, 'icon.icon', 'icon.json'))) {
    failConfigPolicy('packages/desktop/resources/icon.icon must hold the Icon Composer source.');
  }
  const catalogPath = path.join(resourcesDirectory, 'Assets.car');
  // A compiled asset catalog is a BOM store.
  if (
    !existsSync(catalogPath) ||
    !readFileSync(catalogPath).subarray(0, 8).equals(Buffer.from('BOMStore'))
  ) {
    failConfigPolicy(
      'packages/desktop/resources/Assets.car must be the compiled asset catalog; run npm run icons -w docblocks-desktop.',
    );
  }
  if (!copiesResource(mac.extraResources, 'resources/Assets.car', 'Assets.car')) {
    failConfigPolicy(
      'electron-builder.yml mac.extraResources must copy Assets.car into Resources.',
    );
  }

  for (const [fileName, size] of [
    ['trayTemplate.png', 16],
    ['trayTemplate@2x.png', 32],
  ] as const) {
    const trayPath = path.join(resourcesDirectory, fileName);
    if (!existsSync(trayPath) || !isPngOfSize(trayPath, size, size)) {
      failConfigPolicy(`packages/desktop/resources/${fileName} must be a ${size}x${size} PNG.`);
    }
    if (!copiesResource(mac.extraResources, `resources/${fileName}`, `resources/${fileName}`)) {
      failConfigPolicy(
        `electron-builder.yml mac.extraResources must copy ${fileName} into resources.`,
      );
    }
  }

  process.stdout.write('electron-builder.yml: macOS Icon Composer icon + menu bar template OK\n');
}

requireMacIcons();

/** The opt-in tray reads its notification-area icon from resources at runtime. */
function requireWindowsTrayIcon(): void {
  if (!isRecord(config) || !isRecord(config.win)) {
    failConfigPolicy('electron-builder.yml must contain a win configuration.');
  }
  if (!copiesResource(config.win.extraResources, 'resources/icon.ico', 'resources/icon.ico')) {
    failConfigPolicy('electron-builder.yml win.extraResources must copy icon.ico into resources.');
  }
  process.stdout.write('electron-builder.yml: Windows tray icon OK\n');
}

requireWindowsTrayIcon();

/** electron-builder replaces any tile missing here with its sample art, the Electron logo. */
function requireMicrosoftStoreTiles(): void {
  const tiles: readonly (readonly [string, number, number])[] = [
    ['StoreLogo', 50, 50],
    ['Square44x44Logo', 44, 44],
    ['Square150x150Logo', 300, 300],
    ['Wide310x150Logo', 620, 300],
  ];
  for (const [name, width, height] of tiles) {
    const file = path.join(repoRoot, 'packages/desktop/resources/appx', `${name}.png`);
    if (!existsSync(file) || !isPngOfSize(file, width, height)) {
      failConfigPolicy(`resources/appx/${name}.png must be a ${width}x${height} PNG.`);
    }
  }
  process.stdout.write('electron-builder.yml: Microsoft Store tiles OK\n');
}

requireMicrosoftStoreTiles();

function requireLinuxPackageMetadata(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }

  const expectedAssociations = [
    {
      ext: 'md',
      mimeType: 'text/markdown',
      description: 'Markdown document',
    },
    {
      ext: 'dbk',
      mimeType: 'application/vnd.docblocks+zip',
      description: 'DocBlocks bundle',
    },
  ] as const;
  const associations = config.fileAssociations;
  if (!Array.isArray(associations)) {
    failConfigPolicy('electron-builder.yml fileAssociations must be configured.');
  }
  const mimeAssociations = associations.filter(
    (association) => isRecord(association) && typeof association.mimeType === 'string',
  );
  if (mimeAssociations.length !== expectedAssociations.length) {
    failConfigPolicy(
      'electron-builder.yml must expose exactly the Markdown and DBK Linux MIME associations.',
    );
  }
  for (const expected of expectedAssociations) {
    const association = mimeAssociations.find(
      (candidate) => isRecord(candidate) && candidate.ext === expected.ext,
    );
    if (
      !isRecord(association) ||
      association.mimeType !== expected.mimeType ||
      association.description !== expected.description
    ) {
      failConfigPolicy(
        `electron-builder.yml ${expected.ext} association must declare ${expected.mimeType} with a user-facing description.`,
      );
    }
  }

  const deb = config.deb;
  if (!isRecord(deb) || deb.packageCategory !== 'editors') {
    failConfigPolicy('electron-builder.yml deb.packageCategory must be editors.');
  }

  process.stdout.write('electron-builder.yml: Linux Markdown/DBK MIME + DEB metadata OK\n');
}

requireLinuxPackageMetadata();

/**
 * Electron names its X11 window class after app.name, which comes from the
 * desktop package.json, while electron-builder writes the launcher's
 * StartupWMClass from desktopName and otherwise falls back to productName.
 * When the two differ, docks show the running window as a separate app.
 */
function requireLinuxWindowAssociation(): void {
  const manifest: unknown = JSON.parse(readFileSync(desktopManifestPath, 'utf8'));
  if (!isRecord(manifest)) {
    failConfigPolicy('packages/desktop/package.json must contain an object.');
  }
  const appName = typeof manifest.productName === 'string' ? manifest.productName : manifest.name;
  if (typeof appName !== 'string' || manifest.desktopName !== `${appName}.desktop`) {
    failConfigPolicy(
      `packages/desktop/package.json desktopName must be "${String(appName)}.desktop" so the Linux launcher's StartupWMClass matches the window class Electron derives from app.name.`,
    );
  }

  process.stdout.write(`Linux window association: StartupWMClass=${appName} OK\n`);
}

requireLinuxWindowAssociation();

/**
 * Linux launchers must not disable the Chromium sandbox.
 *
 * electron-builder's AppImage target writes `Exec=AppRun --no-sandbox %U` into
 * the embedded desktop entry whenever `appImage.executableArgs` is absent and
 * no pinned appimagetool toolset is configured. That flag disables Chromium
 * process sandboxing for every renderer and utility process on the normal
 * menu / file-association / protocol launch path — `sandbox: true` on the
 * BrowserWindow removes Node from the renderer but does not restore OS process
 * isolation. Declaring the option explicitly is what keeps the default off, so
 * an empty array is required rather than merely a flag-free one.
 */
function requireSandboxedLinuxLaunchers(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }

  const sandboxDisablingArguments = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu-sandbox',
    '--disable-namespace-sandbox',
    '--disable-seccomp-filter-sandbox',
  ];

  function requireSandboxSafeExecutableArgs(section: string, value: unknown): void {
    if (!Array.isArray(value)) {
      failConfigPolicy(
        `electron-builder.yml ${section}.executableArgs must be an explicit list so electron-builder cannot supply its sandbox-disabling default.`,
      );
    }
    for (const argument of value) {
      if (typeof argument !== 'string') {
        failConfigPolicy(`electron-builder.yml ${section}.executableArgs must contain strings.`);
      }
      if (sandboxDisablingArguments.includes(argument)) {
        failConfigPolicy(
          `electron-builder.yml ${section}.executableArgs must not disable the Chromium sandbox (${argument}).`,
        );
      }
    }
  }

  // AppImage is the target whose default injects the flag, so it must declare
  // the option. The other Linux launchers only need to stay clean if they
  // choose to pass arguments at all.
  const appImage = config.appImage;
  if (!isRecord(appImage)) {
    failConfigPolicy(
      'electron-builder.yml must configure appImage options so the desktop entry does not inherit --no-sandbox.',
    );
  }
  requireSandboxSafeExecutableArgs('appImage', appImage.executableArgs);

  for (const section of ['linux', 'deb', 'snap', 'flatpak'] as const) {
    const options = config[section];
    if (!isRecord(options) || options.executableArgs === undefined) continue;
    requireSandboxSafeExecutableArgs(section, options.executableArgs);
  }

  process.stdout.write('electron-builder.yml: Linux launchers keep the Chromium sandbox OK\n');
}

requireSandboxedLinuxLaunchers();

function requireMacPrivacyMetadata(): void {
  if (!isRecord(config)) {
    failConfigPolicy('electron-builder.yml must contain an object configuration.');
  }
  const mac = config.mac;
  const extendInfo = isRecord(mac) ? mac.extendInfo : null;
  if (!isRecord(extendInfo)) {
    failConfigPolicy('electron-builder.yml mac.extendInfo must define privacy prompts.');
  }

  const expectedPrompts = {
    NSCameraUsageDescription:
      'DocBlocks accesses the camera only when you choose to record video for a document.',
    NSMicrophoneUsageDescription:
      'DocBlocks accesses the microphone only when you choose to record audio or video for a document, or to dictate into one.',
    NSAudioCaptureUsageDescription:
      'DocBlocks accesses system audio only when you choose to include it in a screen recording.',
  } as const;
  for (const [key, prompt] of Object.entries(expectedPrompts)) {
    if (extendInfo[key] !== prompt) {
      failConfigPolicy(
        `electron-builder.yml mac.extendInfo.${key} must be branded and contextual.`,
      );
    }
  }
  // A usage string alone is not enough: under the hardened runtime (Developer
  // ID) and the sandbox (MAS), capture without the matching device entitlement
  // is refused without a prompt. Packaged smoke cannot see this — it uses fake
  // devices and an unhardened build — so it is enforced here.
  for (const plist of ['entitlements.mac.plist', 'entitlements.mas.plist']) {
    const entitlements = readFileSync(path.join(repoRoot, 'packages/desktop', plist), 'utf8');
    for (const device of ['camera', 'audio-input']) {
      const pattern = new RegExp(
        `<key>com\\.apple\\.security\\.device\\.${device}</key>\\s*<true\\s*/>`,
        'u',
      );
      if (!pattern.test(entitlements)) {
        failConfigPolicy(
          `${plist} must grant com.apple.security.device.${device} to match its usage description.`,
        );
      }
    }
  }
  for (const key of [
    'NSBluetoothAlwaysUsageDescription',
    'NSBluetoothPeripheralUsageDescription',
  ]) {
    if (!Object.hasOwn(extendInfo, key) || extendInfo[key] !== null) {
      failConfigPolicy(
        `electron-builder.yml mac.extendInfo.${key} must be null to remove Electron's unused inherited declaration.`,
      );
    }
  }

  process.stdout.write(
    'electron-builder.yml: branded macOS privacy prompts, device entitlements; Bluetooth removed OK\n',
  );
}

requireMacPrivacyMetadata();

/** `@rpath/` libraries a thin 64-bit Mach-O image links against. */
function machoRpathLibraries(file: string): string[] {
  const bytes = readFileSync(file);
  if (bytes.readUInt32LE(0) !== 0xfeedfacf) {
    failConfigPolicy(`${file} is not a thin 64-bit Mach-O image; extend this check.`);
  }
  const libraries: string[] = [];
  let offset = 32;
  for (let index = bytes.readUInt32LE(16); index > 0; index -= 1) {
    const command = bytes.readUInt32LE(offset);
    // LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB
    if (command === 0xc || command === 0x80000018) {
      const start = offset + bytes.readUInt32LE(offset + 8);
      const name = bytes.toString('utf8', start, bytes.indexOf(0, start));
      if (name.startsWith('@rpath/')) libraries.push(name.slice('@rpath/'.length));
    }
    offset += bytes.readUInt32LE(offset + 4);
  }
  return libraries;
}

/**
 * electron-builder.yml drops macOS ONNX Runtime libraries the binding never
 * loads. Excluding one the installed binding does link (1.24.3 linked its
 * versioned name) would leave narration unable to load.
 */
function requireLoadableOnnxRuntimeOnMac(): void {
  const files = isRecord(config) && Array.isArray(config.files) ? config.files : [];
  const excluded = files.flatMap((entry) => {
    const match =
      typeof entry === 'string'
        ? /^!node_modules\/onnxruntime-node\/bin\/napi-v6\/darwin\/\*\/([^/*]+\.dylib)$/u.exec(
            entry,
          )
        : null;
    return match?.[1] ? [match[1]] : [];
  });
  const darwin = path.join(
    path.dirname(require.resolve('onnxruntime-node/package.json')),
    'bin',
    'napi-v6',
    'darwin',
  );
  for (const arch of readdirSync(darwin)) {
    const directory = path.join(darwin, arch);
    for (const library of machoRpathLibraries(path.join(directory, 'onnxruntime_binding.node'))) {
      if (excluded.includes(library)) {
        failConfigPolicy(
          `electron-builder.yml excludes ${library}, which the darwin/${arch} ONNX Runtime binding loads.`,
        );
      }
      if (!existsSync(path.join(directory, library))) {
        failConfigPolicy(`The darwin/${arch} ONNX Runtime binding loads missing ${library}.`);
      }
    }
  }
  process.stdout.write('electron-builder.yml: macOS ONNX Runtime keeps every library it loads\n');
}

requireLoadableOnnxRuntimeOnMac();

/** The directory Node loads `name` from when resolving it from `fromDirectory`. */
function installedPackageDirectory(name: string, fromDirectory: string): string {
  const lookup = createRequire(path.join(fromDirectory, 'package.json')).resolve.paths(name) ?? [];
  const directory = lookup
    .map((nodeModules) => path.join(nodeModules, name))
    .find((candidate) => existsSync(path.join(candidate, 'package.json')));
  if (!directory) {
    failConfigPolicy(`${name} is not installed where ${fromDirectory} can load it.`);
  }
  return directory;
}

function readJsonRecord(file: string): UnknownRecord {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isRecord(value)) failConfigPolicy(`${file} is not a JSON object.`);
  return value;
}

/**
 * Gezel's knowledge embedder and relevance model import Transformers.js from
 * the desktop app. electron-builder.yml keeps only its Node builds, so both
 * Node exports must survive that exclusion. Its eager `sharp` import and its
 * unused `onnxruntime-web` dependency must resolve to the stubs in
 * vendor/transformers-compat, never to native libvips or 145 MB of browser
 * WebAssembly builds.
 */
function requireTransformersRuntime(): void {
  const files = isRecord(config) && Array.isArray(config.files) ? config.files : [];
  const kept = files.flatMap((entry) => {
    const match =
      typeof entry === 'string'
        ? /^!node_modules\/@huggingface\/transformers\/dist\/!\(([^)]+)\)$/u.exec(entry)
        : null;
    return match?.[1] ? match[1].split('|') : [];
  });
  const transformers = installedPackageDirectory(
    '@huggingface/transformers',
    path.dirname(desktopManifestPath),
  );
  const exportsNode = readJsonRecord(path.join(transformers, 'package.json')).exports;
  const node = isRecord(exportsNode) ? exportsNode.node : undefined;
  for (const condition of ['import', 'require']) {
    const entry = isRecord(node) ? node[condition] : undefined;
    const target = isRecord(entry) ? entry.default : undefined;
    if (typeof target !== 'string' || !target.startsWith('./dist/')) {
      failConfigPolicy(`@huggingface/transformers no longer exports a Node ${condition} build.`);
    }
    if (!kept.includes(target.slice('./dist/'.length))) {
      failConfigPolicy(
        `electron-builder.yml excludes ${target}, the Transformers.js Node ${condition} build Gezel loads.`,
      );
    }
    if (!existsSync(path.join(transformers, target))) {
      failConfigPolicy(
        `@huggingface/transformers is missing its Node ${condition} build ${target}.`,
      );
    }
  }
  for (const name of ['sharp', 'onnxruntime-web']) {
    const manifest = readJsonRecord(
      path.join(installedPackageDirectory(name, transformers), 'package.json'),
    );
    if (manifest.docblocksCompatibilityStub !== true) {
      failConfigPolicy(
        `@huggingface/transformers resolves the real ${name}; it must load the stub in vendor/transformers-compat.`,
      );
    }
  }
  process.stdout.write(
    'electron-builder.yml: Transformers.js ships its Node builds over the sharp and onnxruntime-web stubs\n',
  );
}

requireTransformersRuntime();

/** Every string under `value`, with the export conditions that lead to it. */
function exportTargets(value: unknown, conditions: readonly string[] = []): [string[], string][] {
  if (typeof value === 'string') return [[[...conditions], value]];
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    exportTargets(child, [...conditions, key]),
  );
}

/**
 * Two exclusions keep files out of app.asar that a shipped build never reads:
 * zod's TypeScript sources, and the Python sidecar of Gezel's MLX provider,
 * which the store profile never builds. Each holds only while the package
 * keeps the layout it was written against, so fail here when one moves on.
 */
function requireUnreadSourcesStayOut(): void {
  const files = isRecord(config) && Array.isArray(config.files) ? config.files : [];
  for (const entry of [
    '!node_modules/zod/src/**',
    '!node_modules/**/node_modules/zod/src/**',
    '!node_modules/@bendyline/gezel-inference/dist/providers/mlx/python/**',
  ]) {
    if (!files.includes(entry)) failConfigPolicy(`electron-builder.yml must exclude ${entry}.`);
  }
  const desktop = path.dirname(desktopManifestPath);
  const inference = installedPackageDirectory('@bendyline/gezel-inference', desktop);
  // zod is loaded by Gezel, so check the copy Gezel resolves.
  const zod = installedPackageDirectory('zod', inference);
  for (const [conditions, target] of exportTargets(
    readJsonRecord(path.join(zod, 'package.json')).exports,
  )) {
    // `@zod/source` is a custom condition for zod's own development; Node and
    // Electron never select it. Type declarations are not loaded at runtime.
    if (conditions.includes('@zod/source') || conditions.includes('types')) continue;
    if (target.startsWith('./src/')) {
      failConfigPolicy(
        `electron-builder.yml excludes zod/src, but zod now loads ${target} (${conditions.join(' > ')}).`,
      );
    }
  }
  const sidecar = path.join(inference, 'dist', 'providers', 'mlx', 'python');
  if (!existsSync(sidecar)) {
    failConfigPolicy(
      'Gezel no longer keeps the MLX Python sidecar in dist/providers/mlx/python; update the exclusion in electron-builder.yml.',
    );
  }
  // Node reads one file in there: the manifest of Python model code Gezel
  // reviewed (`providers/mlx/vetted-code.js`), consulted only when a `.gezmodel`
  // import carries MLX model code. Shipped builds never run MLX, and without
  // the file Gezel accepts no model code, which is what they want.
  const absentIsSafe = new Set(['gezel_vetted/manifest.json']);
  const loadable = readdirSync(sidecar, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.(?:[cm]?js|json|node)$/u.test(file) && !absentIsSafe.has(file));
  if (loadable.length > 0) {
    failConfigPolicy(
      `electron-builder.yml excludes the MLX Python sidecar, which now holds files Node can load: ${loadable.join(', ')}.`,
    );
  }
  process.stdout.write(
    'electron-builder.yml: zod sources and the MLX Python sidecar stay out of app.asar\n',
  );
}

requireUnreadSourcesStayOut();

for (const [platformName, targetName] of [
  ['win', 'nsis'],
  ['mac', 'dmg'],
  ['mac', 'zip'],
  ['linux', 'AppImage'],
  ['linux', 'deb'],
] as const) {
  requireTargetArchitectures(
    platformName,
    targetName,
    platformName === 'mac' ? ['arm64'] : ['x64', 'arm64'],
  );
}

process.stdout.write(
  'electron-builder.yml: Apple Silicon macOS; x64 + arm64 Windows/Linux release matrix OK\n',
);

const configuredFiles =
  typeof config === 'object' && config !== null && 'files' in config ? config.files : null;
const requiredSourceExclusions = [
  '!dist/**/*.map',
  '!node_modules/**/*.map',
  '!node_modules/**/*.flow',
];
if (
  !Array.isArray(configuredFiles) ||
  requiredSourceExclusions.some((pattern) => !configuredFiles.includes(pattern))
) {
  process.stderr.write(
    'electron-builder.yml must exclude generated and dependency source metadata from packaged artifacts.\n',
  );
  process.exit(1);
}

if (desktopDependencyExclusions.some((pattern) => !configuredFiles.includes(pattern))) {
  failConfigPolicy(
    "electron-builder.yml must exclude Gezel's unused vulnerable glob dependencies.",
  );
}

interface DesktopManifest {
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly version?: string;
}

type DependencySection = 'dependencies' | 'devDependencies';

function parseExactVersion(
  version: string,
  description: string,
): readonly [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (!match) {
    failConfigPolicy(`${description} must use an exact semantic-version pin; found ${version}.`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function requireAtLeast(version: string, minimum: string, description: string): void {
  const actualParts = parseExactVersion(version, description);
  const minimumParts = parseExactVersion(minimum, `${description} minimum`);
  for (let index = 0; index < actualParts.length; index += 1) {
    if (actualParts[index] > minimumParts[index]) return;
    if (actualParts[index] < minimumParts[index]) {
      failConfigPolicy(`${description} ${version} is below the safe minimum ${minimum}.`);
    }
  }
}

function readPackageManifest(manifestPath: string): DesktopManifest {
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as DesktopManifest;
}

function requireSafePin(
  manifest: DesktopManifest,
  section: DependencySection,
  packageName: string,
  minimum: string,
  description: string,
): string {
  const pin = manifest[section]?.[packageName];
  if (!pin) {
    failConfigPolicy(`${description} must declare ${packageName} in ${section}.`);
  }
  requireAtLeast(pin, minimum, `${description} ${packageName}`);
  return pin;
}

function requireResolvedVersion(
  manifestPath: string,
  minimum: string,
  description: string,
  expected?: string,
): void {
  const version = readPackageManifest(manifestPath).version;
  if (!version) {
    failConfigPolicy(`${description} has no package version at ${manifestPath}.`);
  }
  requireAtLeast(version, minimum, description);
  if (expected !== undefined && version !== expected) {
    failConfigPolicy(`${description} resolved to ${version}, but the manifest pins ${expected}.`);
  }
}

// These floors close audited desktop release findings that npm audit does not
// reliably model as shipped application dependencies:
// - Electron 43.8.13 contains the 43.4.1 and 43.4.2 fixes for
//   GHSA-gr2m-v5gq-v685, GHSA-9qh4-3jw8-366w,
//   GHSA-j84w-jfhq-vhvj, and GHSA-qmv3-fv6v-rmhq, plus the 43.5.1–43.8.1
//   fixes for GHSA-fw47-9c62-h3vw, GHSA-2p8c-gr87-2676,
//   GHSA-x562-297c-g43g, GHSA-98mx-cjp9-gchm, GHSA-3qxv-5xgr-q7w9,
//   GHSA-h3v5-h239-pg29, GHSA-997q-gvvc-jwmx, and GHSA-jr5w-w6x2-84p9
// - GHSA-7g7r-gx96-252g: unsafe AppImage LD_LIBRARY_PATH construction
// - GHSA-p2f4-r6v6-j797: electron-updater signature validation bypass
// - GHSA-5p4m-2wfm-xmqj: js-yaml prototype pollution
// Validate both the direct pins and the dependency closures that electron-builder
// will place into the distributable, so a lockfile regression fails `npm run all`.
function requireSafeDesktopReleaseDependencies(): void {
  const rootManifest = readPackageManifest(path.join(repoRoot, 'package.json'));
  const desktopManifest = readPackageManifest(desktopManifestPath);
  const chokidarPin = requireSafePin(
    desktopManifest,
    'dependencies',
    'chokidar',
    '4.0.3',
    'desktop literal-path watcher (GHSA-VFJ7-8CJW-P6XM)',
  );
  requireResolvedVersion(
    path.join(path.dirname(createRequire(desktopManifestPath).resolve('chokidar')), 'package.json'),
    '4.0.3',
    'resolved desktop watcher',
    chokidarPin,
  );
  const rootElectronPin = requireSafePin(
    rootManifest,
    'devDependencies',
    'electron',
    '43.8.13',
    'workspace Electron runtime',
  );
  const desktopElectronPin = requireSafePin(
    desktopManifest,
    'devDependencies',
    'electron',
    '43.8.13',
    'desktop Electron runtime',
  );
  if (desktopElectronPin !== rootElectronPin) {
    failConfigPolicy(
      `desktop Electron pin ${desktopElectronPin} must match workspace pin ${rootElectronPin}.`,
    );
  }
  const builderPin = requireSafePin(
    desktopManifest,
    'devDependencies',
    'electron-builder',
    '26.15.0',
    'desktop packager',
  );
  const updaterPin = requireSafePin(
    desktopManifest,
    'dependencies',
    'electron-updater',
    '6.8.9',
    'desktop runtime',
  );
  const yamlPin = requireSafePin(
    rootManifest,
    'devDependencies',
    'js-yaml',
    '4.3.1',
    'workspace runtime resolution',
  );

  requireResolvedVersion(
    require.resolve('electron/package.json'),
    '43.8.13',
    'resolved Electron runtime',
    rootElectronPin,
  );

  const builderManifestPath = require.resolve('electron-builder/package.json');
  const builderRequire = createRequire(builderManifestPath);
  requireResolvedVersion(builderManifestPath, '26.15.0', 'resolved electron-builder', builderPin);
  requireResolvedVersion(
    builderRequire.resolve('app-builder-lib/package.json'),
    '26.15.0',
    'resolved AppImage builder',
  );

  const updaterManifestPath = require.resolve('electron-updater/package.json');
  const updaterRequire = createRequire(updaterManifestPath);
  requireResolvedVersion(updaterManifestPath, '6.8.9', 'resolved electron-updater', updaterPin);
  requireResolvedVersion(
    updaterRequire.resolve('builder-util-runtime/package.json'),
    '9.7.0',
    'resolved updater runtime',
  );
  requireResolvedVersion(
    updaterRequire.resolve('js-yaml/package.json'),
    '4.3.1',
    'resolved updater YAML parser',
    yamlPin,
  );

  process.stdout.write('desktop release dependencies: targeted shipped-runtime floors OK\n');
}

requireSafeDesktopReleaseDependencies();

// Both `require('x')` and a dynamic `import('x')` load a package at runtime:
// tsup leaves `import()` in place for external ESM-only packages (the Gezel
// SDK), and electron-builder still has to ship them.
function collectRuntimeRequires(source: string): Set<string> {
  const runtimeRequires = new Set<string>();
  for (const match of source.matchAll(/\b(?:require|import)\((['"])([^'"]+)\1\)/gu)) {
    runtimeRequires.add(match[2]);
  }
  return runtimeRequires;
}

function packageNameFromSpecifier(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

// Production dependencies are copied wholesale by electron-builder. Keep that
// list equal to the packages the built main process actually loads — main and
// the utility processes it forks (every `dist/main/*.cjs`); renderer libraries
// belong in devDependencies because Vite already emitted them.
if (!existsSync(mainPath)) {
  process.stderr.write(
    `Desktop main artifact is missing at ${mainPath}; build desktop before validating it.\n`,
  );
  process.exit(1);
}
const desktopManifest = JSON.parse(readFileSync(desktopManifestPath, 'utf8')) as DesktopManifest;
const declaredRuntimeDependencies = new Set([
  ...Object.keys(desktopManifest.dependencies ?? {}),
  ...Object.keys(desktopManifest.optionalDependencies ?? {}),
]);
if (declaredRuntimeDependencies.has('ffmpeg-static')) {
  failConfigPolicy(
    'Desktop production dependencies must not include host-native ffmpeg-static; GIF export uses the packaged ffmpeg.wasm core.',
  );
}
const mainRequires = new Set(
  readdirSync(path.dirname(mainPath))
    .filter((file) => file.endsWith('.cjs'))
    .flatMap((file) => [
      ...collectRuntimeRequires(readFileSync(path.join(path.dirname(mainPath), file), 'utf8')),
    ]),
);
// Optional peers a shipped Gezel package imports itself, so main never names
// them. Each is allowed only while that package still declares the peer.
const gezelPeerRuntimes: Readonly<Record<string, string>> = {
  '@huggingface/transformers': '@bendyline/gezel-knowledge',
};
// Resolve loaders as the inference package that imports them does: npm may
// nest them under it rather than hoist them beside the desktop package.
const gezelInference = installedPackageDirectory(
  '@bendyline/gezel-inference',
  path.dirname(desktopManifestPath),
);
for (const [dependency, loader] of Object.entries(gezelPeerRuntimes)) {
  const loaderManifest = readJsonRecord(
    path.join(installedPackageDirectory(loader, gezelInference), 'package.json'),
  );
  const peers = loaderManifest.peerDependencies;
  if (!isRecord(peers) || typeof peers[dependency] !== 'string') {
    failConfigPolicy(
      `${loader} no longer declares ${dependency} as a peer; remove it from the desktop dependencies or load it from main.`,
    );
  }
}
const requiredPackages = new Set([
  ...[...mainRequires]
    .filter((specifier) => specifier !== 'electron' && !isBuiltin(specifier))
    .map(packageNameFromSpecifier),
  ...Object.keys(gezelPeerRuntimes),
]);
const undeclaredPackages = [...requiredPackages].filter(
  (dependency) => !declaredRuntimeDependencies.has(dependency),
);
const unusedProductionDependencies = [...declaredRuntimeDependencies].filter(
  (dependency) => !requiredPackages.has(dependency),
);
if (undeclaredPackages.length > 0 || unusedProductionDependencies.length > 0) {
  process.stderr.write(
    [
      undeclaredPackages.length > 0
        ? `Desktop main has undeclared runtime dependencies: ${undeclaredPackages.join(', ')}`
        : '',
      unusedProductionDependencies.length > 0
        ? `Desktop production dependencies are not loaded by main: ${unusedProductionDependencies.join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n') + '\n',
  );
  process.exit(1);
}

process.stdout.write('desktop production dependencies: main-runtime-only OK\n');

// Electron's sandboxed preload exposes only a very small CommonJS surface.
// Workspace/package imports that tsup leaves as runtime `require()` calls make
// the entire preload fail before contextBridge exposes docBlocksHost. Inspect
// the artifact produced by the preceding desktop build, not just source config.
if (!existsSync(preloadPath)) {
  process.stderr.write(
    `Desktop preload artifact is missing at ${preloadPath}; build desktop before validating it.\n`,
  );
  process.exit(1);
}

const preload = readFileSync(preloadPath, 'utf8');
const runtimeRequires = collectRuntimeRequires(preload);
const unsupportedRequires = [...runtimeRequires].filter((specifier) => specifier !== 'electron');
if (unsupportedRequires.length > 0) {
  process.stderr.write(
    `Sandboxed preload contains unsupported runtime require(s): ${unsupportedRequires.join(', ')}\n`,
  );
  process.exit(1);
}

if (!preload.includes('exposeInMainWorld("docBlocksHost"')) {
  process.stderr.write('Sandboxed preload does not expose the docBlocksHost bridge.\n');
  process.exit(1);
}

process.stdout.write('desktop preload: sandbox bundle OK\n');
