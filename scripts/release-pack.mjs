#!/usr/bin/env node
// Build first. Audit the exact tarballs to publish, outside the workspace.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = mkdtempSync(join(tmpdir(), 'pictor-release-'))
const order = ['core', 'video-core', 'skia', 'luts-classic', 'ui', 'video-android', 'video-skia', 'video-ui', 'video-text']
const versions = new Map(order.map((dir) => {
  const p = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'))
  return [p.name, p.version]
}))
const report = []
for (const dir of order) {
  const cwd = join(root, 'packages', dir)
  const source = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  const tarball = join(out, `${dir}-${source.version}.tgz`)
  execFileSync('pnpm', ['pack', '--out', tarball], { cwd, stdio: 'pipe' })
  const files = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n')
  const p = JSON.parse(execFileSync('tar', ['-xOf', tarball, 'package/package.json'], { encoding: 'utf8' }))
  assert.equal(p.name, `@pictor-sdk/${dir}`)
  assert.equal(p.private, undefined)
  assert.equal(p.publishConfig.access, 'public')
  for (const field of ['main', 'module', 'types', 'react-native']) {
    if (p[field]) assert(files.includes(`package/${p[field].replace(/^\.\//, '')}`), `${p.name}: missing ${field}`)
  }
  for (const file of ['LICENSE', 'README.md', 'src/index.ts']) assert(files.includes(`package/${file}`), `${p.name}: missing ${file}`)
  for (const file of files) {
    assert(!/(^|\/)(\.env[^/]*|\.npmrc|node_modules|\.git|\.gradle|\.cxx|__tests__)(\/|$)/.test(file), `unsafe file: ${file}`)
    assert(!/\.(tgz|apk|aab|jks|keystore|p8|pem|test\.tsx?|test\.jsx?)$/.test(file), `unsafe file: ${file}`)
    assert(!file.startsWith('package/android/build/'), `build artifact: ${file}`)
    assert(!file.startsWith('package/android/src/test/'), `test artifact: ${file}`)
  }
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(p[field] ?? {})) {
      assert(!/^(workspace:|file:|link:)/.test(range), `unresolved ${p.name} ${name}: ${range}`)
      assert(!name.startsWith('@pictor/'), `old scope: ${name}`)
      if (name.startsWith('@pictor-sdk/')) {
        assert(versions.has(name), `unknown internal package: ${name}`)
        assert.equal(range, `^${versions.get(name)}`, `unexpected internal range: ${name}`)
      }
    }
  }
  if (dir === 'video-android') {
    for (const file of ['react-native.config.js', 'app.plugin.js', 'plugin/gradleProperties.js', 'android/build.gradle', 'android/CMakeLists.txt', 'android/src/main/AndroidManifest.xml', 'android/src/main/cpp/pictor_videosurface.cpp', 'src/NativePictorVideo.ts']) {
      assert(files.includes(`package/${file}`), `missing Android input: ${file}`)
    }
    assert.equal(p.codegenConfig.jsSrcsDir, 'src')
  }
  const unpacked = join(out, 'unpacked', dir)
  mkdirSync(unpacked, { recursive: true })
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked])
  const bytes = readFileSync(tarball)
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  report.push({ name: p.name, version: p.version, tarball, integrity, bytes: bytes.length, files: files.length })
  console.log(`${p.name}@${p.version}: ${files.length} files, ${bytes.length} bytes — PASS`)
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n')
console.log(`Audited artifacts and publish order: ${join(out, 'manifest.json')}`)
