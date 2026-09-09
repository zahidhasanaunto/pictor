/**
 * Finding rail items in the screen's source, without mis-parsing them.
 *
 * The obvious regex — `\{\s*id: '...',\s*label: [^}]*?\}` — is wrong, and was
 * wrong twice. `[^}]*?` stops at the first closing brace, so any item whose
 * label interpolates a value (`` label={`Vol ${percent}%`} ``) matches only a
 * fragment, and the fragment does not contain the `icon:` that follows. The
 * scanner then reports a perfectly good item as iconless.
 *
 * This is the same defect that once truncated a scan on a `}` inside a string
 * literal. The fix is to stop pretending an object can be matched by a regex:
 * count braces. `${...}` is balanced, so counting handles interpolation for
 * free.
 */

/** Every `{ id: '…', label: … }` object literal in `source`, whole. */
export function railItems(source: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = []
  const starts = [...source.matchAll(/\{\s*id: '([a-z-]+)',\s*label:/g)]

  for (const start of starts) {
    const from = start.index!
    let depth = 0
    let end = from
    for (let i = from; i < source.length; i += 1) {
      const c = source[i]
      if (c === '{') depth += 1
      else if (c === '}') {
        depth -= 1
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    out.push({ id: start[1]!, text: source.slice(from, end) })
  }
  return out
}

/** Rail items that carry no `icon:`. */
export function railItemsWithoutIcon(source: string): string[] {
  return railItems(source)
    .filter((item) => !item.text.includes('icon:'))
    .map((item) => item.id)
}
