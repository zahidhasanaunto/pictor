import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    'react',
    'react-native',
    '@shopify/react-native-skia',
    'react-native-reanimated',
    'react-native-worklets',
    'react-native-gesture-handler',
    '@pictor-sdk/core',
    '@pictor-sdk/skia',
  ],
})
