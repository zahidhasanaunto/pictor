import { createId } from './id'
import { type Command, type EditorDocument, type Layer } from './types'

/**
 * Merge helper for `layer/patchData`: nested plain objects merge key-wise,
 * everything else (arrays, primitives, null, class instances) replaces.
 * DECISION: deep-merge so `patch: { color: { lut: … } }` doesn't clobber
 * sibling keys like `color.adjustments` (see README headless example).
 * Setting a key to `undefined` deletes it.
 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}

function deepMerge(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = isPlainObject(base) ? { ...base } : {}
  for (const key of Object.keys(patch)) {
    const value = patch[key]
    if (value === undefined) {
      delete out[key]
    } else if (isPlainObject(value)) {
      out[key] = deepMerge(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

/** Documents are JSON-serializable by design; avoids structuredClone (not on all Hermes versions). */
function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function updateLayer(
  doc: EditorDocument,
  id: string,
  fn: (layer: Layer) => Layer,
): EditorDocument {
  const index = doc.layers.findIndex((l) => l.id === id)
  if (index === -1) return doc // unknown ids are no-ops that don't throw
  const layer = doc.layers[index]!
  const next = fn(layer)
  if (next === layer) return doc
  const layers = doc.layers.slice()
  layers[index] = next
  return { ...doc, layers }
}

/**
 * The one pure reducer. Immutable: the input document is never touched;
 * no-ops (unknown ids, history/* commands) return the same reference so
 * callers can cheaply detect "nothing changed".
 */
export function reduce(doc: EditorDocument, cmd: Command): EditorDocument {
  switch (cmd.type) {
    case 'layer/add': {
      const layers = doc.layers.slice()
      const at = cmd.at === undefined ? layers.length : clamp(cmd.at, 0, layers.length)
      layers.splice(at, 0, cmd.layer)
      return { ...doc, layers }
    }

    case 'layer/remove': {
      const layers = doc.layers.filter((l) => l.id !== cmd.id)
      if (layers.length === doc.layers.length) return doc
      return { ...doc, layers }
    }

    case 'layer/reorder': {
      const from = doc.layers.findIndex((l) => l.id === cmd.id)
      if (from === -1) return doc
      const to = clamp(cmd.to, 0, doc.layers.length - 1)
      if (from === to) return doc
      const layers = doc.layers.slice()
      const [layer] = layers.splice(from, 1)
      layers.splice(to, 0, layer!)
      return { ...doc, layers }
    }

    case 'layer/transform':
      return updateLayer(doc, cmd.id, (layer) => ({
        ...layer,
        transform: { ...layer.transform, ...cmd.patch },
      }))

    case 'layer/patch':
      return updateLayer(doc, cmd.id, (layer) => {
        // id/type/data are excluded by the Command type; strip defensively too.
        const { id: _id, type: _type, data: _data, ...rest } = cmd.patch as Record<string, unknown>
        return { ...layer, ...rest } as Layer
      })

    case 'layer/patchData':
      return updateLayer(doc, cmd.id, (layer) => ({
        ...layer,
        data: deepMerge(layer.data, cmd.patch),
      }))

    case 'layer/duplicate': {
      const index = doc.layers.findIndex((l) => l.id === cmd.id)
      if (index === -1) return doc
      const original = doc.layers[index]!
      const copy: Layer = {
        ...deepClone(original),
        id: createId(),
        ...(original.name !== undefined ? { name: `${original.name} copy` } : {}),
      }
      const layers = doc.layers.slice()
      layers.splice(index + 1, 0, copy)
      return { ...doc, layers }
    }

    case 'doc/patch': {
      const next = { ...doc }
      if (cmd.patch.size !== undefined) next.size = cmd.patch.size
      if (cmd.patch.background !== undefined) next.background = cmd.patch.background
      if (cmd.patch.meta !== undefined) next.meta = { ...doc.meta, ...cmd.patch.meta }
      return next
    }

    // History commands are handled by the history wrapper, never here.
    case 'history/undo':
    case 'history/redo':
    case 'history/beginBatch':
    case 'history/endBatch':
    case 'history/cancelBatch':
      return doc

    default: {
      // Exhaustiveness: a new Command member must be handled above.
      const _exhaustive: never = cmd
      return doc
    }
  }
}
