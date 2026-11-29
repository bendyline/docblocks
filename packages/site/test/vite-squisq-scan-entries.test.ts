import { expect } from 'chai';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { squisqAwareScanEntries } from '../../../scripts/vite-squisq-scan-entries.js';

// Directory symlinks need a privilege on Windows that junctions do not.
const SYMLINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

const posix = (file: string): string => file.replace(/\\/g, '/');

describe('squisqAwareScanEntries', () => {
  let base: string;
  let root: string;
  let scope: string;
  let viteRoot: string;

  function writeFile(file: string, content = 'export {};\n'): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  /** The POSIX path the helper reports for a file in a package's dist. */
  function distEntry(packageDir: string, file: string): string {
    return posix(path.join(fs.realpathSync(packageDir), 'dist', file));
  }

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'docblocks-squisq-scan-'));
    root = path.join(base, 'docblocks');
    scope = path.join(root, 'node_modules', '@bendyline');
    viteRoot = path.join(root, 'packages', 'app');
    fs.mkdirSync(scope, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('lists the app entries, then every built Squisq module including chunks and workers', () => {
    const core = path.join(scope, 'squisq');
    const editor = path.join(scope, 'squisq-editor-react');
    writeFile(path.join(core, 'dist', 'index.js'));
    writeFile(path.join(core, 'dist', 'markdown', 'index.js'));
    writeFile(path.join(editor, 'dist', 'chunk-ABC123.js'));
    writeFile(path.join(editor, 'dist', 'index.js'));
    writeFile(path.join(editor, 'dist', 'workers', 'parse.worker.mjs'));

    expect(
      squisqAwareScanEntries({
        viteRoot,
        appEntries: ['index.html', 'workers/index.worker.ts'],
        repoRoot: root,
      }),
    ).to.deep.equal([
      posix(path.join(viteRoot, 'index.html')),
      posix(path.join(viteRoot, 'workers', 'index.worker.ts')),
      distEntry(core, 'index.js'),
      distEntry(core, 'markdown/index.js'),
      distEntry(editor, 'chunk-ABC123.js'),
      distEntry(editor, 'index.js'),
      distEntry(editor, 'workers/parse.worker.mjs'),
    ]);
  });

  it('skips files and packages that never run as browser modules', () => {
    const react = path.join(scope, 'squisq-react');
    const video = path.join(scope, 'squisq-video-react');
    writeFile(path.join(react, 'dist', 'index.js'));
    writeFile(path.join(react, 'dist', 'index.d.ts'));
    writeFile(path.join(react, 'dist', 'index.js.map'), '{}');
    writeFile(path.join(react, 'dist', 'index.cjs'));
    writeFile(path.join(react, 'dist', 'squisq-player.global.js'));
    writeFile(path.join(video, 'dist', 'index.js'));
    writeFile(path.join(video, 'dist', 'vite', 'index.js'), 'import "vite";\n');
    writeFile(path.join(scope, 'squisq-cli', 'dist', 'index.js'), 'import "node:fs";\n');
    writeFile(path.join(scope, 'gezel-retrieval', 'dist', 'index.js'));

    expect(squisqAwareScanEntries({ viteRoot, appEntries: [], repoRoot: root })).to.deep.equal([
      distEntry(react, 'index.js'),
      distEntry(video, 'index.js'),
    ]);
  });

  it('reads a linked package from its real location', () => {
    const checkout = path.join(base, 'squisq', 'packages', 'formats');
    writeFile(path.join(checkout, 'dist', 'pdf', 'index.js'));
    fs.symlinkSync(checkout, path.join(scope, 'squisq-formats'), SYMLINK_TYPE);

    expect(squisqAwareScanEntries({ viteRoot, appEntries: [], repoRoot: root })).to.deep.equal([
      posix(path.join(fs.realpathSync(checkout), 'dist', 'pdf', 'index.js')),
    ]);
  });

  it('is only the app entries before Squisq is installed or built', () => {
    fs.mkdirSync(path.join(scope, 'squisq-editor-react'));
    const appOnly = [posix(path.join(viteRoot, 'index.html'))];

    expect(
      squisqAwareScanEntries({ viteRoot, appEntries: ['index.html'], repoRoot: root }),
    ).to.deep.equal(appOnly);

    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
    expect(
      squisqAwareScanEntries({ viteRoot, appEntries: ['index.html'], repoRoot: root }),
    ).to.deep.equal(appOnly);
  });
});
