import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Plain Node, deliberately: video-core must be provably free of anything
    // that needs a DOM or a device.
    environment: 'node',
    passWithNoTests: true,
    coverage: { provider: 'v8', include: ['src/**'] },
  },
})
