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
const order = ['core', 'video-core', 'skia', 'luts-classic', 'ui', 'video-android', 'video-ios', 'video-skia', 'video-ui', 'video-text']
const versions = new Map(order.map((dir) => {
  const p = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'))
  return [p.name, p.version]
}))

/** What npm holds for one exact version, or null if it holds nothing. */
function publishedIntegrity(name, version) {
  try {
    return JSON.parse(
      execFileSync('npm', ['view', `${name}@${version}`, '--json', 'dist.integrity'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    )
  } catch {
    return null
  }
}

/*
  The release is every package whose version is not on npm yet. The rest are
  not repacked, and that is deliberate rather than an omission.

  A package whose own sources did not change still *packs* differently once a
  workspace sibling's version moves, because `workspace:^` is rewritten to the
  sibling's current version. When `video-core` went to 0.1.1, `video-android`
  and `video-ui` repacked with `^0.1.1` peers under their published 0.1.0 —
  unchanged code, new bytes, same version number. npm would refuse it, and
  listing it as publishable would be worse than useless.

  Nothing needs republishing for that: a published `^0.1.0` already admits
  0.1.1. `checkStillCompatible` proves it rather than assuming it.
*/
const release = order.filter((dir) => {
  const p = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'))
  return publishedIntegrity(p.name, p.version) === null
})
const held = order.filter((dir) => !release.includes(dir))

/**
 * The version already on npm still satisfies every published dependant.
 *
 * Checked against what npm actually serves, not against the working tree: the
 * question is whether somebody who installs the published artifact today gets a
 * tree that resolves.
 */
function checkStillCompatible(dir) {
  const local = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'))
  const manifest = JSON.parse(
    execFileSync('npm', ['view', `${local.name}@${local.version}`, '--json'], { encoding: 'utf8' }),
  )
  const ranges = { ...manifest.peerDependencies, ...manifest.dependencies }
  for (const [name, range] of Object.entries(ranges)) {
    if (!name.startsWith('@pictor-sdk/')) continue
    const wanted = versions.get(name)
    assert(wanted, `${local.name}: unknown internal package ${name}`)
    // 0.x caret: >=x.y.z <x.(y+1).0 — the only range shape this repo publishes
    const [rMajor, rMinor, rPatch] = range.replace(/^\^/, '').split('.').map(Number)
    const [wMajor, wMinor, wPatch] = wanted.split('.').map(Number)
    const ok =
      wMajor === rMajor &&
      (rMajor > 0
        ? wMinor > rMinor || (wMinor === rMinor && wPatch >= rPatch)
        : wMinor === rMinor && wPatch >= rPatch)
    assert(
      ok,
      `${local.name}@${local.version} declares ${name} ${range}, which does not admit ${wanted}. ` +
        `Bump and republish it, or hold ${name} back.`,
    )
  }
  console.log(`${local.name}@${local.version}: unchanged on npm, and still admits this release`)
}

const report = []
for (const dir of release) {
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
  if (dir === 'video-ios') {
    for (const file of ['react-native.config.js', 'PictorVideoIos.podspec', 'ios/PictorVideoIos.h', 'ios/PictorVideoIos.mm', 'src/NativePictorVideoIos.ts']) {
      assert(files.includes(`package/${file}`), `missing iOS input: ${file}`)
    }
    assert.equal(p.codegenConfig.jsSrcsDir, 'src')
    assert.equal(p.codegenConfig.name, 'PictorVideoIosSpec')
  }
  const unpacked = join(out, 'unpacked', dir)
  mkdirSync(unpacked, { recursive: true })
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked])
  const bytes = readFileSync(tarball)
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`

  assert.equal(
    publishedIntegrity(p.name, p.version),
    null,
    `${p.name}@${p.version} appeared on npm while this ran. Re-run.`,
  )
  report.push({ name: p.name, version: p.version, tarball, integrity, bytes: bytes.length, files: files.length })
  console.log(`${p.name}@${p.version}: ${files.length} files, ${bytes.length} bytes — PASS`)
}
for (const dir of held) checkStillCompatible(dir)

writeFileSync(join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n')
console.log(`\nPublish, in this order:`)
for (const entry of report) console.log(`  npm publish ${entry.tarball} --access public`)
console.log(`\nAudited artifacts and publish order: ${join(out, 'manifest.json')}`)
