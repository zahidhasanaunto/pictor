#!/usr/bin/env node
/**
 * Generate (or verify) the public API inventory.
 *
 * Every exported name is a compatibility promise. Without a written-down
 * surface, the promise is whatever happens to be re-exported that week — the
 * milestone-8 audit found 387 exported names, a number of them internals that
 * had leaked out of an index file.
 *
 *   node scripts/api-surface.mjs            regenerate docs/API-SURFACE.md
 *   node scripts/api-surface.mjs --check    fail if it drifted
 *
 * Prefer `pnpm verify`, which builds first — this reads the built `.d.ts` so it
 * sees exactly what a consumer sees, including types, which a runtime
 * `Object.keys` on the module cannot.
 *
 * The parsing is exported so it can be tested against fixtures; only the CLI
 * runs on import as main.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const PACKAGES = [
  'core',
  'skia',
  'ui',
  'luts-classic',
  'video-core',
  'video-android',
  'video-ios',
  'video-skia',
  'video-text',
  'video-ui',
]
const OUT = join(ROOT, 'docs/API-SURFACE.md')

/**
 * Stability, by explicit declaration only.
 *
 * The repository states the API is `@experimental` until 1.0, so **absence of a
 * tag cannot mean stable** — that would have the inventory contradict the
 * README. A name is stable only when someone wrote `@stable` on it, which is a
 * deliberate act; everything else is `pre-1.0`, meaning public and usable but
 * not yet carrying a compatibility guarantee.
 */
export function stabilityOf(doc) {
  if (!doc) return 'pre-1.0'
  if (doc.includes('@experimental')) return 'experimental'
  if (doc.includes('@stable')) return 'stable'
  return 'pre-1.0'
}

/** Names the entry point exports, however they got there. */
export function exportedNames(dts) {
  const names = new Set()
  for (const block of dts.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of block[1].split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim()
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name)
    }
  }
  return names
}

/**
 * Names forwarded straight from another package, with no local declaration.
 *
 * Maps the *exported* name to `{ from, original }` — `export { A as B } from
 * 'x'` must be looked up in `x` as `A`, not `B`.
 */
export function reExports(dts) {
  const out = new Map()
  for (const block of dts.matchAll(/export\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    for (const part of block[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/, '')
      if (!cleaned) continue
      const [original, alias] = cleaned.split(/\s+as\s+/).map((s) => s.trim())
      const exported = alias ?? original
      if (/^[A-Za-z_$][\w$]*$/.test(exported)) {
        out.set(exported, { from: block[2], original })
      }
    }
  }
  return out
}

/**
 * The declaration for `name`, with the doc comment **immediately** above it.
 *
 * Found by locating the declaration and scanning backwards, rather than by one
 * regex with an optional leading comment: that form matches a comment from far
 * earlier in the file, which credited unrelated declarations with each other's
 * docs and inflated the `@experimental` count six-fold.
 */
export function declarationOf(dts, name) {
  const pattern = new RegExp(
    `^(?:export\\s+)?(?:declare\\s+)?(const|function|class|interface|type|enum)\\s+${name}\\b`,
    'm',
  )
  const match = pattern.exec(dts)
  if (!match) return null
  const before = dts.slice(0, match.index).replace(/\s+$/, '')
  if (!before.endsWith('*/')) return { doc: '', kind: match[1] }
  const start = before.lastIndexOf('/**')
  if (start === -1) return { doc: '', kind: match[1] }
  const doc = before.slice(start)
  // Well-formed means exactly one comment: no inner terminator.
  if (doc.slice(0, -2).includes('*/')) return { doc: '', kind: match[1] }
  return { doc, kind: match[1] }
}

/**
 * Classify one exported name.
 *
 * A forwarded name is **resolved through to its source declaration** and
 * inherits that declaration's documentation and stability. Crediting a
 * re-export blindly would let an undocumented or experimental name pass simply
 * by being forwarded, so a lookup that fails reports `unknown` rather than
 * silently counting as documented.
 *
 * `load(specifier)` returns the `.d.ts` of a workspace package, or `null`.
 */
export function describe(name, dts, load) {
  const local = declarationOf(dts, name)
  if (local) {
    return {
      name,
      kind: local.kind,
      documented: local.doc.trim().startsWith('/**') ? 'yes' : '—',
      stability: stabilityOf(local.doc),
    }
  }
  const forwarded = reExports(dts).get(name)
  if (!forwarded) return { name, kind: 'unknown', documented: 'unknown', stability: 'unknown' }

  const sourceDts = load(forwarded.from)
  if (!sourceDts) {
    return {
      name,
      kind: `re-export (${forwarded.from})`,
      documented: 'unknown',
      stability: 'unknown',
    }
  }
  const source = declarationOf(sourceDts, forwarded.original)
  if (!source) {
    return {
      name,
      kind: `re-export (${forwarded.from})`,
      documented: 'unknown',
      stability: 'unknown',
    }
  }
  return {
    name,
    kind: `${source.kind} via ${forwarded.from}`,
    documented: source.doc.trim().startsWith('/**') ? `yes (at source)` : '—',
    stability: stabilityOf(source.doc),
  }
}

/** Build the whole inventory. `load` reads a package's built types. */
export function inventory(load) {
  const lines = [
    '# Public API surface',
    '',
    '<!-- Generated by `pnpm api`. Do not edit by hand. -->',
    '',
    'Every name here is a compatibility promise. A diff in this file during review',
    'is the point: an export added by accident is as much a commitment as one added',
    'on purpose, and at 1.0 removing it is a breaking change.',
    '',
    '## Stability',
    '',
    '| label | meaning |',
    '| --- | --- |',
    '| `experimental` | Tagged `@experimental`. May change in any release. The whole plugin API is experimental until 1.0. |',
    '| `pre-1.0` | Public and usable, but carries no compatibility guarantee yet. The default before 1.0. |',
    '| `stable` | Tagged `@stable`. Deliberately committed to; breaking it needs a major version. |',
    '| `unknown` | A re-export whose source declaration could not be resolved. Treat as a defect in this inventory. |',
    '',
    'Nothing is `stable` by default. The repository states the API is experimental',
    'until 1.0, so absence of a tag cannot mean a guarantee — a name becomes stable',
    'only when someone deliberately marks it.',
    '',
  ]
  const totals = { names: 0, documented: 0, byStability: {} }

  for (const pkg of PACKAGES) {
    const dts = load(`@pictor-sdk/${pkg}`)
    if (!dts) throw new Error(`missing built types for @pictor-sdk/${pkg} — run \`pnpm build\` first`)
    const names = [...exportedNames(dts)].sort((a, b) => a.localeCompare(b))
    const rows = names.map((name) => describe(name, dts, load))

    totals.names += rows.length
    totals.documented += rows.filter((r) => r.documented.startsWith('yes')).length
    for (const r of rows) {
      totals.byStability[r.stability] = (totals.byStability[r.stability] ?? 0) + 1
    }

    lines.push(`## @pictor-sdk/${pkg}`, '')
    lines.push(`${rows.length} exported names.`, '')
    lines.push('| name | kind | documented | stability |', '| --- | --- | --- | --- |')
    for (const r of rows) {
      lines.push(`| \`${r.name}\` | ${r.kind} | ${r.documented} | ${r.stability} |`)
    }
    lines.push('')
  }

  const order = ['stable', 'pre-1.0', 'experimental', 'unknown']
  lines.push(
    '## Totals',
    '',
    `| exported names | documented | ${order.join(' | ')} |`,
    `| --- | --- | ${order.map(() => '---').join(' | ')} |`,
    `| ${totals.names} | ${totals.documented} | ${order.map((k) => totals.byStability[k] ?? 0).join(' | ')} |`,
    '',
  )
  return lines.join('\n')
}

/** Read a workspace package's built types, or `null` for anything else. */
function loadWorkspaceTypes(specifier) {
  const match = /^@pictor-sdk\/([\w-]+)$/.exec(specifier)
  if (!match || !PACKAGES.includes(match[1])) return null
  const path = join(ROOT, 'packages', match[1], 'dist/index.d.ts')
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function main() {
  const generated = inventory(loadWorkspaceTypes)
  if (!process.argv.includes('--check')) {
    writeFileSync(OUT, generated)
    process.stdout.write(`wrote ${OUT.slice(ROOT.length + 1)}\n`)
    return
  }
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : ''
  if (current === generated) {
    process.stdout.write('public API surface is up to date\n')
    return
  }
  const a = current.split('\n')
  const b = generated.split('\n')
  const changes = [
    ...a.filter((l) => l.startsWith('| `') && !b.includes(l)).slice(0, 20).map((l) => `  - ${l}`),
    ...b.filter((l) => l.startsWith('| `') && !a.includes(l)).slice(0, 20).map((l) => `  + ${l}`),
  ]
  process.stdout.write(
    `docs/API-SURFACE.md is out of date.\n${changes.join('\n')}\n\nRun \`pnpm api\` and review the diff.\n`,
  )
  process.exit(1)
}

// Only the CLI runs on import as main, so the parsing above stays testable.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
