/*
  A worklet must not reference another worklet declared later in its file.

  Reanimated's Babel plugin rewrites every `'worklet'` function into

      var f = function fFactory(_ref) { … }({ …captured })

  invoked exactly where the declaration stood. Two things follow. Function
  declarations stop hoisting, and each captured worklet is passed **by value at
  that point**. So a helper declared below its caller is captured as
  `undefined`, and every call fails with "undefined is not a function" — on the
  JS thread as much as the UI one, in release as much as in dev.

  No test in this repo can see it. Vitest does not run the plugin, so without it
  these are ordinary hoisted declarations and the order is irrelevant. It is
  visible only in a bundle built through Babel and run on a device, where it
  arrives as a bare TypeError inside a renderer and reads like a stale cache.
  `imageSourceTransform` calling `zeroed` shipped exactly that way.

  This is a lexical check, not a type-aware one: worklets in a file, in source
  order, and which of them name a later one. That is enough, because the hazard
  is itself purely lexical.
*/
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Every non-test source file below a package's `src` directory. */
function sources(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sources(path))
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      out.push(path)
  }
  return out
}

const files = readdirSync('packages', { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) => {
    try {
      return sources(join('packages', d.name, 'src'))
    } catch {
      return []
    }
  })

/**
 * The index just past a balanced `(…)` starting at `open`.
 *
 * Needed because a parameter list can contain braces — `intrinsic: { width:
 * number }` — so "the first `{` after the name" is not the function body. An
 * earlier version of this check took it to be, decided `imageSourceTransform`
 * was not a worklet at all, and passed the file it was written to catch.
 */
function afterParams(source, open) {
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

const DIRECTIVE = /^\{\s*(?:\/\/[^\n]*\n\s*)*['"]worklet['"]/

/** Every `'worklet'` function in one file, with the name it binds. */
function workletsIn(source) {
  const found = []
  // `function name(…) {` / `const name = (…) => {` / `const name = function`
  const decl =
    /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g
  const arrow =
    /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+)?=\s*(?:async\s+)?(?:function\s*)?\(/g

  for (const re of [decl, arrow]) {
    let m
    while ((m = re.exec(source))) {
      const close = afterParams(source, m.index + m[0].length - 1)
      if (close === -1) continue
      // the body brace, allowing one return-type annotation between the two
      let body = -1
      for (let brace = source.indexOf('{', close); brace !== -1; ) {
        if (DIRECTIVE.test(source.slice(brace, brace + 400))) {
          body = brace
          break
        }
        const next = source.indexOf('{', brace + 1)
        // do not wander into the following declaration looking for one
        if (next === -1 || next - close > 200) break
        brace = next
      }
      if (body === -1) continue
      found.push({ name: m[1], at: m.index })
    }
  }
  return found.sort((a, b) => a.at - b.at)
}

let bad = 0
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  if (!source.includes('worklet')) continue
  const worklets = workletsIn(source)
  if (worklets.length < 2) continue

  for (let i = 0; i < worklets.length; i += 1) {
    const caller = worklets[i]
    const end = i + 1 < worklets.length ? worklets[i + 1].at : source.length
    const body = source.slice(caller.at, end)
    for (const later of worklets.slice(i + 1)) {
      // a call, not a mention in prose: `name(` with no `.` in front
      const call = new RegExp(`(?<![.\\w$])${later.name}\\s*\\(`)
      if (!call.test(body)) continue
      bad += 1
      console.error(
        `${relative(process.cwd(), file)}: worklet \`${caller.name}\` calls ` +
          `\`${later.name}\`, which is declared below it.\n` +
          `  Move \`${later.name}\` above \`${caller.name}\`: the Babel plugin ` +
          `captures it by value where the declaration stands, so as written it ` +
          `is captured as undefined.`,
      )
    }
  }
}

if (bad > 0) {
  console.error(`\ncheck-worklet-order: ${bad} forward reference(s).`)
  process.exit(1)
}
console.log('check-worklet-order: no worklet references one declared below it.')
