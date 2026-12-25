import { expect } from 'chai';
import {
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  hasMasSandboxInheritance,
  parseMasNativeManifest,
  verifyMasNativeFiles,
} from '../main/ai/gezel-mas-native.js';

const require = createRequire(import.meta.url);
const { prepareMasNative, nativeManifest, machoKind } = require('../scripts/prepare-mas-gezel.cjs');
const release = 'test-release';
function macho(type: number): Buffer {
  const header = Buffer.alloc(64);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(0x100000c, 4);
  header.writeUInt32LE(type, 12);
  return Buffer.concat([header, Buffer.from('upstream signed bytes')]);
}

describe('MAS native provenance, layout and signing', () => {
  it('validates XML and current codesign DER output with exactly the two inheritance entitlements', () => {
    const xml =
      '<plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.inherit</key><true/></dict></plist>';
    const der =
      '[Dict]\n\t[Key] com.apple.security.app-sandbox\n\t[Value]\n\t\t[Bool] true\n\t[Key] com.apple.security.inherit\n\t[Value]\n\t\t[Bool] true\n';
    expect(hasMasSandboxInheritance(xml)).to.equal(true);
    expect(hasMasSandboxInheritance(der)).to.equal(true);
    for (const value of [
      '',
      xml.replace('<true/>', '<false/>'),
      xml.replace('</dict>', '<key>extra</key><true/></dict>'),
      der.replace('[Bool] true', '[Bool] false'),
      der.replace('[Bool] true', '[String] true'),
      der + '\t[Key] extra\n\t[Value]\n\t\t[Bool] true\n',
    ])
      expect(hasMasSandboxInheritance(value)).to.equal(false);
  });
  let temp: string;
  let root: string;
  let app: string;
  let previous: string | undefined;
  beforeEach(async function () {
    if (process.platform === 'win32') this.skip();
    temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'docblocks-mas-native-')));
    app = path.join(temp, 'DocBlocks.app');
    root = path.join(app, 'Contents', 'Resources', 'gezel-native');
    previous = process.env.GEZEL_NATIVE_BIN_DIR;
    for (const key of ['darwin-arm64', 'darwin-arm64-metal'])
      await mkdir(path.join(root, key), { recursive: true });
    for (const file of ['gezel-apple-fm', 'uv', 'gezel-sd-server', 'gezel-whisper-server'])
      await writeFile(path.join(root, 'darwin-arm64', file), macho(2), { mode: 0o755 });
    await writeFile(path.join(root, 'darwin-arm64-metal', 'gezel-llama-server'), macho(2), {
      mode: 0o755,
    });
    await writeFile(path.join(root, 'darwin-arm64-metal', 'libggml.dylib'), macho(6));
    await writeFile(path.join(root, 'darwin-arm64-metal', 'libggml-metal.so'), macho(8), {
      mode: 0o755,
    });
    await writeFile(path.join(root, 'darwin-arm64', 'LICENSE.txt'), 'license');
    await symlink('libggml.dylib', path.join(root, 'darwin-arm64-metal', 'libggml.1.dylib'));
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.GEZEL_NATIVE_BIN_DIR;
    else process.env.GEZEL_NATIVE_BIN_DIR = previous;
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  async function prepare(tamper = false) {
    const original = await nativeManifest(root, release);
    const signed: Array<{ file: string; entitlements: string | null }> = [];
    const service = await import('@bendyline/gezel-inference');
    if (tamper) await writeFile(path.join(root, 'darwin-arm64', 'uv'), 'tampered');
    const operation = prepareMasNative({
      root,
      appDir: '/app-source',
      pins: { NATIVE_ENGINE_RELEASE: release },
      identity: 'Apple Distribution: Bendyline',
      service: {
        verifyNativeBinaries: async () => {
          expect(signed).to.have.length(0);
          return service.verifyNativeBinaries({
            candidates: [root],
            release,
            manifest: original,
            platform: 'darwin',
            arch: 'arm64',
            allowStandaloneMacPayload: true,
            verifySignature: async () => ({ accepted: true, result: { status: 'valid' } }),
          });
        },
      },
      relocate: async (file: string) => {
        expect(path.basename(file)).to.equal('gezel-llama-server');
      },
      sign: async (file: string, _identity: string, entitlements: string | null) => {
        signed.push({ file: path.relative(app, file), entitlements });
        await writeFile(
          file,
          Buffer.concat([await readFile(file), Buffer.from(' store signature')]),
        );
      },
    });
    return { original, operation, signed };
  }
  const verify = (
    manifest: ReturnType<typeof parseMasNativeManifest>,
    verifySeal: () => Promise<void> = async () => undefined,
  ) =>
    verifyMasNativeFiles(root, manifest, {
      verifySeal,
      verifySignature: async () => undefined,
    });

  it('verifies source pins, relocates code and signs executable inheritance separately from .so libraries', async () => {
    const { original, operation, signed } = await prepare();
    const manifest = parseMasNativeManifest(await operation, release);
    expect(signed).to.have.length(5);
    for (const helper of ['/gezel-apple-fm', '/gezel-sd-server'])
      expect(signed.find((entry) => entry.file.endsWith(helper))?.entitlements).to.equal(
        '/app-source/entitlements.mas.inherit.plist',
      );
    expect(signed.find((entry) => entry.file.endsWith('.so'))?.entitlements).to.equal(null);
    expect(manifest.files['darwin-arm64/gezel-apple-fm'].sha256).not.to.equal(
      original.platforms['darwin-arm64'].files['gezel-apple-fm'].sha256,
    );
    expect(await readlink(path.join(root, 'darwin-arm64', 'gezel-apple-fm'))).to.equal(
      '../../../Helpers/gezel-apple-fm',
    );
    // UV installs Python packages at runtime; MAS withholds MLX, its only consumer.
    expect(signed.some((entry) => entry.file.endsWith('/uv'))).to.equal(false);
    expect(manifest.files).not.to.have.property('darwin-arm64/uv');
    expect(
      ((await rejected(readFile(path.join(root, 'darwin-arm64', 'uv')))) as NodeJS.ErrnoException)
        .code,
    ).to.equal('ENOENT');
    expect(await readlink(path.join(app, 'Contents', 'Frameworks', 'libggml.1.dylib'))).to.equal(
      'libggml.dylib',
    );
    expect(await readlink(path.join(app, 'Contents', 'Helpers', 'libggml-metal.so'))).to.equal(
      '../Frameworks/libggml-metal.so',
    );
    expect(await readFile(path.join(root, 'darwin-arm64', 'LICENSE.txt'), 'utf8')).to.equal(
      'license',
    );
    // Image generation ships: sd.cpp links ggml statically, so it brings no libraries.
    expect(manifest.files['darwin-arm64/gezel-sd-server']).to.include({
      bundlePath: 'Contents/Helpers/gezel-sd-server',
      kind: 'executable',
    });
    expect(await readlink(path.join(root, 'darwin-arm64', 'gezel-sd-server'))).to.equal(
      '../../../Helpers/gezel-sd-server',
    );
    // The rest of darwin-arm64 stays out.
    expect(
      (
        (await rejected(
          readFile(path.join(root, 'darwin-arm64', 'gezel-whisper-server')),
        )) as NodeJS.ErrnoException
      ).code,
    ).to.equal('ENOENT');
    expect(manifest.files).not.to.have.property('darwin-arm64/gezel-whisper-server');
    await verify(manifest);
    expect(process.env.GEZEL_NATIVE_BIN_DIR).to.equal(previous);
  });

  it('never signs or writes the new manifest if the real source verifier rejects tampering', async () => {
    const { operation, signed } = await prepare(true);
    expect((await rejected(operation)).message).to.contain('MAS native provenance failed');
    expect(signed).to.have.length(0);
    expect(
      ((await rejected(readFile(path.join(root, 'mas-manifest.json')))) as NodeJS.ErrnoException)
        .code,
    ).to.equal('ENOENT');
    expect(process.env.GEZEL_NATIVE_BIN_DIR).to.equal(previous);
  });

  it('requires the newly published helper and ARM64 Mach-O binaries', async () => {
    expect(await machoKind(path.join(root, 'darwin-arm64-metal', 'libggml-metal.so'))).to.equal(
      'library',
    );
    await rm(path.join(root, 'darwin-arm64', 'uv'));
    await nativeManifest(root, release);
    const imageServer = path.join(root, 'darwin-arm64', 'gezel-sd-server');
    const imageBytes = await readFile(imageServer);
    await rm(imageServer);
    expect((await rejected(nativeManifest(root, release))).message).to.contain('Publish and pin');
    await writeFile(imageServer, imageBytes, { mode: 0o755 });
    await rm(path.join(root, 'darwin-arm64', 'gezel-apple-fm'));
    expect((await rejected(nativeManifest(root, release))).message).to.contain('Publish and pin');
  });

  it('rejects release skew, unsafe locations, malformed pins and missing required engines', async () => {
    const { operation } = await prepare();
    const valid = parseMasNativeManifest(await operation, release);
    expect(() => parseMasNativeManifest(valid, 'other-release')).to.throw();
    expect(() => parseMasNativeManifest({ ...valid, unexpected: true }, release)).to.throw();
    for (const logical of ['../escape', '/escape', 'darwin-arm64/__proto__']) {
      const value = structuredClone(valid);
      Object.defineProperty(value.files, logical, {
        enumerable: true,
        value: valid.files['darwin-arm64/gezel-apple-fm'],
      });
      expect(() => parseMasNativeManifest(value, release)).to.throw();
    }
    const withUv = structuredClone(valid);
    withUv.files['darwin-arm64/uv'] = {
      ...valid.files['darwin-arm64/gezel-apple-fm'],
      bundlePath: 'Contents/Helpers/uv',
    };
    withUv.symlinks['darwin-arm64/uv'] = '../../../Helpers/uv';
    expect(() => parseMasNativeManifest(withUv, release)).to.throw('Invalid MAS native file pin');
    const value = structuredClone(valid);
    value.files['darwin-arm64/gezel-apple-fm'].bundlePath = 'Contents/Helpers/../../escape';
    expect(() => parseMasNativeManifest(value, release)).to.throw();
    delete value.files['darwin-arm64/gezel-apple-fm'];
    expect(() => parseMasNativeManifest(value, release)).to.throw();
    const withoutImages = structuredClone(valid);
    delete withoutImages.files['darwin-arm64/gezel-sd-server'];
    delete withoutImages.symlinks['darwin-arm64/gezel-sd-server'];
    expect(() => parseMasNativeManifest(withoutImages, release)).to.throw('image inference');
  });

  it('rejects changed byte hashes, added executables and redirected native symlinks', async () => {
    const { operation } = await prepare();
    const manifest = parseMasNativeManifest(await operation, release);
    const helper = path.join(app, 'Contents', 'Helpers', 'gezel-apple-fm');
    const bytes = await readFile(helper);
    await writeFile(helper, Buffer.alloc(bytes.length, 0x78));
    expect((await rejected(verify(manifest))).message).to.contain('hash mismatch');
    await writeFile(helper, bytes);
    const unexpected = path.join(root, 'darwin-arm64', 'unexpected');
    await writeFile(unexpected, 'binary', { mode: 0o755 });
    expect((await rejected(verify(manifest))).message).to.contain('Unexpected native code');
    await rm(unexpected);
    const link = path.join(root, 'darwin-arm64', 'gezel-apple-fm');
    await rm(link);
    await symlink('../../../Helpers/gezel-llama-server', link);
    expect((await rejected(verify(manifest))).message).to.contain('symlink set changed');
  });

  it('rejects a redirected helper plugin link', async () => {
    const { operation } = await prepare();
    const manifest = parseMasNativeManifest(await operation, release);
    const plugin = path.join(app, 'Contents', 'Helpers', 'libggml-metal.so');
    await rm(plugin);
    await symlink('../Frameworks/libggml.dylib', plugin);
    expect((await rejected(verify(manifest))).message).to.contain('plugin link changed');
  });

  it('checks the package DocBlocks signed: exact pins, with the seal before and after', async () => {
    const { operation } = await prepare();
    const manifest = parseMasNativeManifest(await operation, release);
    let seals = 0;
    await verify(manifest, async () => {
      seals++;
    });
    expect(seals).to.equal(2);
    expect(
      (
        await rejected(
          verify(manifest, async () => {
            throw new Error('invalid seal');
          }),
        )
      ).message,
    ).to.equal('invalid seal');
    let checks = 0;
    expect(
      (
        await rejected(
          verify(manifest, async () => {
            if (++checks === 2) throw new Error('changed seal');
          }),
        )
      ).message,
    ).to.equal('changed seal');
    // Re-signed bytes are never accepted here, even under a valid seal.
    const helper = path.join(app, 'Contents', 'Helpers', 'gezel-apple-fm');
    await writeFile(helper, Buffer.concat([await readFile(helper), Buffer.from(' re-signed')]));
    expect((await rejected(verify(manifest))).message).to.contain('hash mismatch');
  });
});
async function rejected(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected rejection');
}
