import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Resolve @smm/shared to its TypeScript source (vitest runs the SSR/server environment).
  resolve: { conditions: ['@smm/source', 'module', 'node', 'development|production'] },
  ssr: { resolve: { conditions: ['@smm/source', 'module', 'node', 'development|production'], externalConditions: ['@smm/source'] } },
  // Inline SWC options (the build's .swcrc excludes *.test.ts, which must be compiled here).
  plugins: [
    swc.vite({
      swcrc: false,
      module: { type: 'es6' },
      jsc: {
        target: 'es2023',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true, useDefineForClassFields: false },
        keepClassNames: true,
      },
    }),
  ],
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'], environment: 'node' } },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.e2e.test.ts'],
          environment: 'node',
          // One throwaway database + queue prefix per run (global-setup.ts); files share it, so run them serially.
          globalSetup: ['test/global-setup.ts'],
          setupFiles: ['test/setup-env.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
})
