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
  return check(value, new Set())
}

function check(value: unknown, path: Set<unknown>): boolean {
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
        if (!(i in value) || !check(value[i], path)) return false
      }
      return true
    }
    // Only plain objects. A Date, Map, Set, RegExp or class instance either
    // loses its identity or serializes to `{}`.
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
    for (const key of Object.keys(value as object)) {
      if (!check((value as Record<string, unknown>)[key], path)) return false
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
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, i) => equalValue(item, b[i]))
  }

  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!equalValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false
    }
  }
  return true
}
