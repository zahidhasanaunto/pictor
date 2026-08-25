import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',
    passWithNoTests: true,
    coverage: { provider: 'v8', include: ['src/**'] },
  },
})
