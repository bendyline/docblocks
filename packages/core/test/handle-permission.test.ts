import { expect } from 'chai';
import {
  hasTransientUserActivation,
  queryHandlePermission,
  requestHandlePermission,
} from '../src/filesystem/handle-permission.js';

/** Replace `navigator` for one test. Returns a restore. */
function stubNavigator(value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
  return () => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete (globalThis as { navigator?: unknown }).navigator;
  };
}

function withActivation(isActive: boolean): () => void {
  return stubNavigator({ userActivation: { isActive } });
}

function handle(
  query: (mode: string) => Promise<string>,
  requests: string[] = [],
  answer: () => Promise<string> = async () => 'granted',
) {
  return {
    queryPermission: ({ mode }: { mode: string }) => query(mode),
    requestPermission: ({ mode }: { mode: string }) => {
      requests.push(mode);
      return answer();
    },
  };
}

describe('handle permissions', () => {
  describe('queryHandlePermission', () => {
    it('reports what the browser says, without prompting', async () => {
      const requests: string[] = [];
      for (const [state, expected] of [
        ['granted', 'granted'],
        ['denied', 'denied'],
        ['prompt', 'prompt'],
        ['something-new', 'prompt'],
      ] as const) {
        expect(
          await queryHandlePermission(
            handle(async () => state, requests),
            'readwrite',
          ),
        ).to.equal(expected);
      }
      expect(requests).to.deep.equal([]);
    });

    it('reports a handle without a permission API as unsupported', async () => {
      expect(await queryHandlePermission({}, 'read')).to.equal('unsupported');
      expect(await queryHandlePermission(null, 'read')).to.equal('unsupported');
    });

    it('stops waiting on a check that never answers', async () => {
      const never = handle(() => new Promise<string>(() => undefined));
      expect(await queryHandlePermission(never, 'read', { queryTimeoutMs: 5 })).to.equal(
        'unanswered',
      );
    });

    it('treats a refusal as denied and rethrows anything else', async () => {
      const refused = handle(async () => {
        throw new DOMException('no', 'NotAllowedError');
      });
      expect(await queryHandlePermission(refused, 'read')).to.equal('denied');
      const broken = handle(async () => {
        throw new TypeError('boom');
      });
      let thrown: unknown = null;
      try {
        await queryHandlePermission(broken, 'read');
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).to.be.instanceOf(TypeError);
    });
  });

  describe('requestHandlePermission', () => {
    it('does not ask when access is already granted', async () => {
      const requests: string[] = [];
      const restore = withActivation(true);
      try {
        expect(
          await requestHandlePermission(
            handle(async () => 'granted', requests),
            'readwrite',
          ),
        ).to.equal(true);
        expect(requests).to.deep.equal([]);
      } finally {
        restore();
      }
    });

    it('asks only right after the person acted', async () => {
      const requests: string[] = [];
      const lapsed = handle(async () => 'prompt', requests);
      let restore = withActivation(false);
      try {
        expect(await requestHandlePermission(lapsed, 'readwrite')).to.equal(false);
        expect(requests).to.deep.equal([]);
      } finally {
        restore();
      }
      restore = withActivation(true);
      try {
        expect(await requestHandlePermission(lapsed, 'readwrite')).to.equal(true);
        expect(requests).to.deep.equal(['readwrite']);
      } finally {
        restore();
      }
    });

    it('asks after a check that never answers, when the person acted', async () => {
      const requests: string[] = [];
      const restore = withActivation(true);
      try {
        const stalled = handle(() => new Promise<string>(() => undefined), requests);
        expect(await requestHandlePermission(stalled, 'readwrite', { queryTimeoutMs: 5 })).to.equal(
          true,
        );
        expect(requests).to.deep.equal(['readwrite']);
      } finally {
        restore();
      }
    });

    it('does not ask again once the person blocked access, and reports refusals', async () => {
      const requests: string[] = [];
      const restore = withActivation(true);
      try {
        expect(
          await requestHandlePermission(
            handle(async () => 'denied', requests),
            'read',
          ),
        ).to.equal(false);
        expect(requests).to.deep.equal([]);
        const refusing = handle(
          async () => 'prompt',
          requests,
          async () => {
            throw new DOMException('no', 'SecurityError');
          },
        );
        expect(await requestHandlePermission(refusing, 'read')).to.equal(false);
        const declined = handle(
          async () => 'prompt',
          requests,
          async () => 'denied',
        );
        expect(await requestHandlePermission(declined, 'read')).to.equal(false);
      } finally {
        restore();
      }
    });

    it('lets a handle without a permission API through', async () => {
      expect(await requestHandlePermission({}, 'readwrite')).to.equal(true);
    });
  });

  it('assumes activation where the User Activation API is missing', () => {
    let restore = stubNavigator({});
    try {
      expect(hasTransientUserActivation()).to.equal(true);
    } finally {
      restore();
    }
    restore = withActivation(false);
    try {
      expect(hasTransientUserActivation()).to.equal(false);
    } finally {
      restore();
    }
  });
});
