import { expect } from 'chai';
import {
  FsError,
  decodeUtf8Text,
  fsErrorFromUnknown,
  isSerializedFsError,
  isQuotaExceededError,
  isPermissionDeniedError,
  serializeFsError,
} from '@bendyline/docblocks/filesystem';

describe('isPermissionDeniedError', () => {
  it('detects permission-denied FsErrors in either form', () => {
    const denied = new FsError('permission-denied', 'access lapsed');
    expect(isPermissionDeniedError(denied)).to.equal(true);
    expect(isPermissionDeniedError(serializeFsError(denied))).to.equal(true);
    expect(isPermissionDeniedError(new FsError('io', 'other'))).to.equal(false);
  });

  it('detects raw DOMException refusals from browser handles', () => {
    expect(isPermissionDeniedError({ name: 'NotAllowedError', message: 'no' })).to.equal(true);
    expect(isPermissionDeniedError({ name: 'SecurityError', message: 'no' })).to.equal(true);
    expect(isPermissionDeniedError({ name: 'NotFoundError', message: 'gone' })).to.equal(false);
    expect(isPermissionDeniedError(new Error('plain'))).to.equal(false);
    expect(isPermissionDeniedError(null)).to.equal(false);
  });
});

describe('isQuotaExceededError', () => {
  it('detects typed FsError quota codes', () => {
    expect(isQuotaExceededError(new FsError('quota-exceeded', 'disk full'))).to.equal(true);
    expect(isQuotaExceededError(new FsError('io', 'something else'))).to.equal(false);
    expect(isQuotaExceededError(new FsError('permission-denied', 'nope'))).to.equal(false);
  });

  it('detects serialized FsError copies (IPC / postMessage round-trip)', () => {
    const serialized = serializeFsError(new FsError('quota-exceeded', 'disk full'));
    expect(isQuotaExceededError(serialized)).to.equal(true);
    expect(isQuotaExceededError(serializeFsError(new FsError('io', 'other')))).to.equal(false);
  });

  it('detects raw DOMException-shaped errors from unwrapped backends', () => {
    // The File System Access provider does not wrap errors; a quota failure
    // arrives as a plain DOMException whose instanceof may not even hold
    // across realms. Only the name is load-bearing.
    expect(isQuotaExceededError({ name: 'QuotaExceededError', message: 'quota hit' })).to.equal(
      true,
    );
    expect(isQuotaExceededError({ name: 'NotFoundError', message: 'missing' })).to.equal(false);
  });

  it('classifies platform errors routed through fsErrorFromUnknown', () => {
    expect(
      isQuotaExceededError(fsErrorFromUnknown({ code: 'ENOSPC', message: 'disk full' })),
    ).to.equal(true);
    expect(isQuotaExceededError(fsErrorFromUnknown({ code: 'EDQUOT', message: 'quota' }))).to.equal(
      true,
    );
    expect(
      isQuotaExceededError(fsErrorFromUnknown({ name: 'QuotaExceededError', message: 'q' })),
    ).to.equal(true);
    expect(
      isQuotaExceededError(fsErrorFromUnknown({ code: 'ENOENT', message: 'missing' })),
    ).to.equal(false);
  });

  it('rejects unrelated values', () => {
    expect(isQuotaExceededError(new Error('QuotaExceededError mentioned in message'))).to.equal(
      false,
    );
    expect(isQuotaExceededError(null)).to.equal(false);
    expect(isQuotaExceededError(undefined)).to.equal(false);
    expect(isQuotaExceededError('QuotaExceededError')).to.equal(false);
    expect(isQuotaExceededError(42)).to.equal(false);
  });
});

describe('unavailable storage', () => {
  it('maps timeouts and unreachable networks to a retryable unavailable error', () => {
    // macOS fails a read of an online-only OneDrive file with ETIMEDOUT at
    // once when OneDrive is not running.
    for (const code of ['ETIMEDOUT', 'ENETDOWN', 'ENETUNREACH', 'EHOSTDOWN', 'EHOSTUNREACH']) {
      const error = fsErrorFromUnknown({ code, message: `${code}: connection timed out, read` });
      expect(error.code, code).to.equal('unavailable');
      expect(error.retryable, code).to.equal(true);
    }
    expect(fsErrorFromUnknown({ code: 'EIO', message: 'i/o error' }).code).to.equal('io');
  });

  it('survives a serialized round trip', () => {
    const serialized = serializeFsError(new FsError('unavailable', 'download failed'));
    expect(isSerializedFsError(serialized)).to.equal(true);
    expect(fsErrorFromUnknown(serialized).code).to.equal('unavailable');
  });
});

describe('decodeUtf8Text', () => {
  it('decodes valid UTF-8 without replacement', () => {
    expect(decodeUtf8Text(new Uint8Array([0x63, 0x61, 0x66, 0xc3, 0xa9]))).to.equal('caf\u00e9');
  });

  it('rejects malformed UTF-8 as a serializable corruption error', () => {
    let failure: unknown;
    try {
      decodeUtf8Text(new Uint8Array([0xc3, 0x28]), { path: '/broken.md' });
    } catch (error: unknown) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(FsError);
    expect((failure as FsError).code).to.equal('corrupt');
    expect((failure as FsError).path).to.equal('/broken.md');
    expect(isSerializedFsError((failure as FsError).toJSON())).to.equal(true);
  });
});
