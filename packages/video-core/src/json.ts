/**
 * The persisted-data boundary.
 *
 * A project claims to be "plain JSON by construction". That claim was previously
 * only a comment: `MediaSource`, an overlay's `data` and every `meta` bag were
 * `unknown`, so a host could store a `Date`, a `Map`, a class instance, a native
 * handle, a function or a `BigInt` in them. `JSON.stringify` **silently drops**
 * the first four kinds of value and **throws** on the last, and neither outcome
 * was distinguishable from a successful save.
 *
 * So the claim is now a type and a runtime check. Opaque payloads stay opaque —
 * this package still never interprets them — but they must be *representable*.
 *
 * DECISION: a native decoder handle is not a source. `MediaSource` is a
 * serializable **descriptor** (a URI, an asset id, a small record); a host
 * holding platform handles keeps them in its own table keyed by that
 * descriptor. The alternative — an injected source codec on serialize and
 * deserialize — buys generality this package cannot test in Node and would put
 * a host-supplied function on the path of every save.
 *
 * @experimental
 */

/** Anything `JSON.stringify` round-trips without loss. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** A record of persisted values — what a `meta` bag is allowed to hold. */
export type JsonObject = { [key: string]: JsonValue }

/**
 * Whether a value survives a JSON round trip unchanged.
 *
 * Stricter than "`JSON.stringify` does not throw", deliberately. `undefined`, a
 * function and a `Symbol` do not throw — they vanish, taking their key with
 * them — and `NaN` and `Infinity` do not throw either, they come back as `null`.
 * A save that quietly loses a field is worse than one that fails, so all of them
 * are rejected here.
 *
 * Cycles terminate: a value already on the current path is not JSON, and
 * checking the path rather than a global seen-set keeps a legitimately shared
 * sub-object (the same style record on two overlays) valid.
 */
export function isJsonValue(value: unknown): value is JsonValue {
  return check(value, new Set(), 0)
}

/**
 * How deep a persisted payload may nest.
 *
 * A 5,000-deep chain of `{ next: … }` is legal JSON that `JSON.parse` will
 * happily produce, and walking it recursively overflows the stack — a crash in
 * the middle of validation, which is the one place that must never crash.
 * Beyond this depth a payload is rejected as unrepresentable rather than
 * checked, which is honest: nothing in a timeline needs 64 levels, and a value
 * this deep is far likelier to be a mistake than a document.
 */
export const MAX_JSON_DEPTH = 64

function check(value: unknown, path: Set<unknown>, depth: number): boolean {
  if (depth > MAX_JSON_DEPTH) return false
  if (value === null) return true
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return true
    case 'number':
      // NaN and ±Infinity serialize to null — a silent change of meaning.
      return Number.isFinite(value)
    case 'object':
      break
    default:
      // undefined, function, symbol, bigint
      return false
  }

  if (path.has(value)) return false
  path.add(value)
  try {
    if (Array.isArray(value)) {
      // A sparse array's holes serialize as null, so length must match content.
      for (let i = 0; i < value.length; i++) {
        if (!(i in value) || !check(value[i], path, depth + 1)) return false
      }
      return true
    }
    // Only plain objects. A Date, Map, Set, RegExp or class instance either
    // loses its identity or serializes to `{}`.
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
    for (const key of Object.keys(value as object)) {
      if (!check((value as Record<string, unknown>)[key], path, depth + 1)) return false
    }
    return true
  } finally {
    path.delete(value)
  }
}

/**
 * Structural equality over persisted values.
 *
 * The reducer needs this, not `===`. An opaque payload is data the host owns and
 * frequently rebuilds — a composer re-deriving `{ text, style }` on every
 * keystroke hands over a fresh object that means exactly what the old one did.
 * Comparing by identity there records an undoable edit per keystroke that
 * restores nothing.
 *
 * Key order is irrelevant; a present-but-`undefined` key is not the same as an
 * absent one, because the two serialize identically but read differently.
 */
export function equalValue(a: unknown, b: unknown): boolean {
  return compare(a, b, 0)
}

function compare(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true
  // Same bound as `isJsonValue`, for the same reason: this walks host-supplied
  // payloads, and a comparison must not be able to take the reducer down.
  if (depth > MAX_JSON_DEPTH) return false
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, i) => compare(item, b[i], depth + 1))
  }

  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!compare((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1)) {
      return false
    }
  }
  return true
}
