import { defineConfig } from 'vitest/config'

/**
 * The example app has tests for exactly one thing: the host boundary.
 *
 * Acquisition is the example's job, not a package's — no picker dependency may
 * enter `@pictor-sdk/*` — so the only place its failure modes can be pinned is
 * here. Everything else on this app is verified on a device.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    passWithNoTests: true,
  },
  resolve: {
    alias: {
      '@pictor-sdk/video-core': new URL('../../packages/video-core/src/index.ts', import.meta.url)
        .pathname,
    },
  },
})
