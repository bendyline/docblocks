import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

// Renderer surfaces run in a browser context and reach privileged capability
// only through the two seams: FileSystemProvider for user documents, and
// DocBlocksHostAPI (`getDocBlocksHost()`) for everything Electron exposes.
// Reaching for `electron` or a Node builtin directly breaks the build for the
// web surfaces and the security model for the desktop one, so these are the
// "hard rules" from AGENTS.md expressed as lint rather than as prose.
const NODE_BUILTIN_IMPORT_PATTERNS = [
  {
    group: ['node:*'],
    message:
      'Renderer code runs in a browser context. Use the FileSystemProvider seam or getDocBlocksHost() from @bendyline/docblocks/host.',
  },
];

const NODE_BUILTIN_BARE_IMPORTS = [
  'fs',
  'fs/promises',
  'path',
  'os',
  'child_process',
  'worker_threads',
  'module',
];

const ELECTRON_IMPORT_RESTRICTION = {
  name: 'electron',
  message:
    'Renderer code must never import electron. Use getDocBlocksHost() from @bendyline/docblocks/host and degrade gracefully where a capability is absent.',
};

/**
 * `isElectronHost()` was a single boolean standing in for a dozen unrelated
 * decisions — filesystem backend, export destinations, menu commands, window
 * chrome, storage warnings — and no non-Electron host can answer it honestly
 * either way. Ask what the host can DO instead. Identity questions that are
 * genuinely about the product (a documentation URL, say) read
 * `getHostEnvironment()?.surface` and say so at the call site.
 */
const HOST_CAPABILITY_RESTRICTION = {
  name: '@bendyline/docblocks/host',
  importNames: ['isElectronHost'],
  message:
    'Ask a capability instead: hostSupports(...), hasDocBlocksHost(), or getHostEnvironment().',
};

/**
 * packages/react folders by layer (docs/architecture/layers.md). The shell kit
 * is the generic app chrome; product folders are what make the app DocBlocks.
 * DocBlocksShell/ holds both today and is not listed until it is split.
 */
const SHELL_KIT_FOLDERS = [
  'AppMenu',
  'Calculation',
  'components',
  'FileExplorer',
  'FolderPicker',
  'Git',
  'hooks',
  'layout',
  'preferences',
  'Proofing',
  'WorkspaceIndex',
  'WorkspacePicker',
  'WorkspaceSettings',
];
const PRODUCT_FOLDERS = [
  'Ai',
  'AutoVideo',
  'Home',
  'Presentation',
  'QuickJot',
  'Study',
  'Tasks',
  'VoiceNotes',
];

function browserContextImportRule(extraPaths = []) {
  return [
    'error',
    {
      paths: [
        ELECTRON_IMPORT_RESTRICTION,
        HOST_CAPABILITY_RESTRICTION,
        ...NODE_BUILTIN_BARE_IMPORTS.map((name) => ({
          name,
          message:
            'Renderer code runs in a browser context. Use the FileSystemProvider seam or getDocBlocksHost() from @bendyline/docblocks/host.',
        })),
        ...extraPaths,
      ],
      patterns: NODE_BUILTIN_IMPORT_PATTERNS,
    },
  ];
}

export default tseslint.config(
  // Global ignores
  {
    ignores: [
      '**/dist/**',
      'packages/mobile/ios/App/App/public/**',
      'packages/mobile/android/app/src/main/assets/public/**',
      'packages/mobile/android/**/build/**',
      'packages/mobile/android/capacitor-cordova-android-plugins/**',
      '**/node_modules/**',
      '**/*.config.ts',
      '**/*.config.js',
      '**/vitest.setup.ts',
      // Both hold a downloaded VS Code distribution, not our source. Linting
      // the desktop archive alone reports ~37k errors from workbench bundles
      // and exhausts the default heap before eslint can finish.
      '**/.vscode-test-web/**',
      '**/.vscode-test/**',
      '**/playwright-report/**',
      '**/reports/**',
      '**/test-results/**',
      // Gitignored local release audits, including throwaway repro scripts.
      '.release-audit-*/**',
      'release-candidate-audit/**',
      'ship-audit/**',
    ],
  },

  // Base JS recommended rules
  js.configs.recommended,

  // TypeScript recommended
  ...tseslint.configs.recommended,

  // React hooks rules for react & site packages
  {
    files: [
      'packages/react/**/*.{ts,tsx}',
      'packages/site/**/*.{ts,tsx}',
      'packages/vscode/webview/**/*.{ts,tsx}',
    ],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // useLatestCallback takes useCallback's arguments; check its dependencies too.
      'react-hooks/exhaustive-deps': ['warn', { additionalHooks: '(useLatestCallback)' }],
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // Project-wide rule overrides
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },

  // Renderer = site + desktop renderer. Browser context; no electron, no node:*.
  {
    files: [
      'packages/desktop/renderer/**/*.{ts,tsx}',
      'packages/site/src/**/*.{ts,tsx}',
      'packages/mobile/src/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': browserContextImportRule(),
    },
  },

  // Shared UI is mounted by every surface, so it must never branch on which
  // shell it is running in. NOTE: renderer surfaces get this same restriction
  // through browserContextImportRule() rather than a second block here — a
  // flat-config block REPLACES rule options for overlapping files rather than
  // merging them, so a separate block would silently drop their electron and
  // node: import bans.
  {
    files: ['packages/react/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { paths: [HOST_CAPABILITY_RESTRICTION] }],
    },
  },

  // Layers (docs/architecture/layers.md): the shell kit in packages/react is
  // what another app built on this pattern reuses, so it must not reach up
  // into DocBlocks' own product features. Repeats the host-capability ban for
  // the same reason as above: this block replaces that one for these files.
  {
    files: SHELL_KIT_FOLDERS.map((folder) => `packages/react/src/${folder}/**/*.{ts,tsx}`),
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [HOST_CAPABILITY_RESTRICTION],
          patterns: [
            {
              group: PRODUCT_FOLDERS.map((folder) => `**/${folder}/**`),
              message:
                'Shell kit code must not import a product feature (docs/architecture/layers.md). Pass it in as a prop or slot, or move the shared part down into the kit.',
            },
          ],
        },
      ],
    },
  },

  // Layer 2, the engine (docs/architecture/layers.md): headless document work
  // that the app, the CLI, MCP and docbench all run. It needs no window, so it
  // may not reach React, the editor, Squisq's React packages or the app's own
  // UI package; what it needs from them comes in as an argument.
  {
    files: ['packages/engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(react|react-dom)(/|$)|^@bendyline/(squisq-editor-react|squisq-react|squisq-video-react|docblocks-react)(/|$)|^@bendyline/gezel-app-kit/react(/|$)',
              message:
                'The engine runs with no window (docs/architecture/layers.md). Take what you need from the editor or the UI as an argument instead.',
            },
          ],
        },
      ],
    },
  },

  // The VS Code webview is a sandboxed browser context on the far side of a
  // postMessage boundary: it additionally must never import `vscode` itself.
  // The only host contract is the discriminated union in core.
  {
    files: ['packages/vscode/webview/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': browserContextImportRule([
        {
          name: 'vscode',
          message:
            'The webview is a sandboxed browser context. Cross the boundary with the postMessage messages in @bendyline/docblocks/vscode instead.',
        },
      ]),
    },
  },

  // Test file relaxations
  {
    files: ['**/__tests__/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': 'off',
    },
  },

  // CommonJS scripts (electron-builder hooks) run in Node with require().
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'no-console': 'off',
    },
  },

  // Electron main and preload run in Node.
  {
    files: ['packages/desktop/main/**/*.ts', 'packages/desktop/preload/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              importNames: ['safeStorage'],
              message:
                'DocBlocks never uses the OS credential store: a keychain item prompts whenever the code signature changes. Keep secrets in owner-only files (see main/ai/ai-credentials.ts).',
            },
          ],
        },
      ],
    },
  },

  // Disable rules that conflict with Prettier (must be last)
  prettier,
);
