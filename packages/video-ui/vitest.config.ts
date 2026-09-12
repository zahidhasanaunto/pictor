import { defineConfig } from 'vitest/config'

const stub = (name: string) => new URL(`./test/stubs/${name}.ts`, import.meta.url).pathname

export default defineConfig({
  test: {
    environment: 'node',
    passWithNoTests: true,
    coverage: { provider: 'v8', include: ['src/**'] },
  },
  resolve: {
    alias: {
      'react-native-gesture-handler': stub('gesture-handler'),
      'react-native-reanimated': stub('reanimated'),
      'react-native': stub('react-native'),
      '@pictor-sdk/video-core': new URL('../video-core/src/index.ts', import.meta.url).pathname,
    },
  },
})
