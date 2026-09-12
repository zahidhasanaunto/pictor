import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  // keep PNGs external: dist/index.* sits next to assets/, so the
  // '../assets/*.png' specifiers still resolve — no duplicated megabytes
  external: ['@pictor-sdk/core', /\.png$/],
})
