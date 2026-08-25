import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    passWithNoTests: true,
    coverage: { provider: 'v8', include: ['src/**'] },
  },
  resolve: {
    alias: {
      '@pictor/core': new URL('../core/src/index.ts', import.meta.url).pathname,
      '@pictor/skia': new URL('../skia/src/index.ts', import.meta.url).pathname,
    },
  },
})
