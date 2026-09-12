import type { EditorRegistry, FontDefinition } from '@pictor-sdk/core'

/**
 * Which faces exist, and whether the renderer can draw each one *now*.
 *
 * ## Why the old bookkeeping was not enough
 *
 * The first version recorded which families had been *attempted* and swallowed
 * every rejection. That cannot tell a face still loading from one that will
 * never load, so a catalog built on it would answer `ready` for nothing and
 * `missing` for everything in flight — and the sheet's whole job is to tell a
 * person which of those they are looking at.
 *
 * So state is per face and terminal failure is recorded rather than discarded.
 * **`ready` means the provider used by measurement and rasterisation can
 * prepare that exact face now**, because the only thing that sets it is the
 * successful registration itself.
 *
 * ## Revisions
 *
 * `revision` moves when observable state moves — a face changing status, or a
 * ready face's underlying resource being replaced. It does not move for a read,
 * for a duplicate notification, or for a load that finishes with the same
 * result the store already had. Anything else and every consumer that keys a
 * cache on it re-does its work for nothing.
 *
 * A readiness change also notifies subscribers, which is how the text
 * renderer's `setFonts` bumps its own resource counter and discards paragraphs
 * measured against fonts that have since changed.
 *
 * ## Identity
 *
 * A face has an `id` that documents store and a `family` that the layout engine
 * is asked for. They are not the same thing: two devices can resolve one family
 * name to different files. `resolve` is the single place a span's declared
 * identity becomes something drawable, including the compatibility path for
 * documents written before ids existed.
 *
 * Loading itself is injected, so this file holds no platform code and its
 * lifecycle is testable without a GPU.
 *
 * @experimental
 */

/** @experimental */
export type FontStatus = 'ready' | 'pending' | 'missing'

/** @experimental */
export interface FontFaceRecord {
  id: string
  family: string
  label: string
  weight?: number
  style?: 'normal' | 'italic'
}

/**
 * The face that is always drawable.
 *
 * Registered synchronously and never loaded, because it *is* the provider's
 * default path — asking for it is asking for what the engine falls back to
 * anyway. Making it depend on an asynchronous asset attempt would give the
 * editor a window in which no font at all is ready, and a sheet that cannot be
 * saved because the system font is still loading.
 *
 * @experimental
 */
export const SYSTEM_FACE: FontFaceRecord = { id: 'system', family: 'System', label: 'System' }

/** What a face's load produced. `null` family means the provider's default. @experimental */
export interface FontResource {
  /** Something the provider can register, or `null` for the default path. */
  handle: unknown
  /** Changes when the same id is backed by different bytes. */
  resourceId: string
}

/** @experimental */
export interface FontStoreOptions {
  /**
   * Acquire a face. Rejection is a terminal failure and is recorded, never
   * swallowed: the reason becomes the face's diagnostic cause.
   */
  load(face: FontFaceRecord): Promise<FontResource>
  /** Install a loaded face so measurement and rasterisation can use it. */
  register(face: FontFaceRecord, resource: FontResource): void
}

/** @experimental */
export interface FontStore {
  readonly revision: number
  faces(): readonly FontFaceRecord[]
  status(faceId: string): FontStatus
  /** Why a face is missing. For logs and diagnostics, never for a person. */
  causeOf(faceId: string): string | undefined
  /** The resource identity a ready face is currently backed by. */
  resourceOf(faceId: string): string | undefined
  /** Declare the faces that should exist. Idempotent. */
  ensure(registry: Pick<EditorRegistry, 'fonts'>): void
  /**
   * Try a missing face again.
   *
   * Only a missing face: retrying a pending one would start a second load, and
   * retrying a ready one would drop a working face to pending for no reason.
   * Returns whether a retry was actually started.
   */
  retry(faceId: string): boolean
  /**
   * A span's declared identity, resolved to something drawable.
   *
   * `fontId` is authoritative when present. A span without one — written before
   * ids existed — resolves by family, which is the documented compatibility
   * path. An id this store does not have stays missing and is never quietly
   * swapped for one that is available.
   */
  resolve(span: { fontId?: string; fontFamily?: string }): {
    faceId: string
    family: string
    status: FontStatus
  }
  subscribe(listener: () => void): () => void
  dispose(): void
}

interface Entry {
  face: FontFaceRecord
  status: FontStatus
  cause?: string
  resourceId?: string
  /** Which load attempt owns this entry. Completions from older ones are dropped. */
  generation: number
  inFlight: boolean
}

const labelOf = (font: FontDefinition): string => font.label ?? font.family
const idOf = (font: FontDefinition): string =>
  (font as FontDefinition & { id?: string }).id ?? font.family

/** @experimental */
export function createFontStore(options: FontStoreOptions): FontStore {
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()
  let revision = 0
  let disposed = false

  // Synchronously ready, before any asynchronous work exists at all.
  entries.set(SYSTEM_FACE.id, {
    face: SYSTEM_FACE,
    status: 'ready',
    resourceId: 'provider-default',
    generation: 0,
    inFlight: false,
  })
  options.register(SYSTEM_FACE, { handle: null, resourceId: 'provider-default' })

  function notify(changed: boolean) {
    if (!changed || disposed) return
    revision += 1
    for (const listener of [...listeners]) listener()
  }

  function settle(
    faceId: string,
    generation: number,
    next: { status: FontStatus; cause?: string; resourceId?: string },
  ) {
    const entry = entries.get(faceId)
    if (!entry || disposed) return
    /*
      A completion from a superseded attempt is dropped.

      Retry starts a new generation, and the old promise may still land — later
      than the new one, with an older answer. Accepting it would let a failure
      that has already been retried past overwrite the success that replaced it.
    */
    if (entry.generation !== generation) return
    entry.inFlight = false
    const same =
      entry.status === next.status &&
      entry.cause === next.cause &&
      entry.resourceId === next.resourceId
    entry.status = next.status
    entry.cause = next.cause
    entry.resourceId = next.resourceId
    notify(!same)
  }

  function start(entry: Entry) {
    // Deduplicated: a second request while one is in flight joins the first
    // rather than racing it.
    if (entry.inFlight) return
    entry.inFlight = true
    const generation = entry.generation
    options.load(entry.face).then(
      (resource) => {
        try {
          options.register(entry.face, resource)
        } catch (error) {
          settle(entry.face.id, generation, {
            status: 'missing',
            cause: `register failed: ${String(error)}`,
          })
          return
        }
        // Ready only after the exact face is installed, never before.
        settle(entry.face.id, generation, { status: 'ready', resourceId: resource.resourceId })
      },
      (error: unknown) => {
        settle(entry.face.id, generation, { status: 'missing', cause: String(error) })
      },
    )
  }

  return {
    get revision() {
      return revision
    },

    faces: () => [...entries.values()].map((e) => e.face),

    status(faceId) {
      return entries.get(faceId)?.status ?? 'missing'
    },

    causeOf(faceId) {
      const entry = entries.get(faceId)
      if (entry) return entry.cause
      return 'no such face in this catalog'
    },

    resourceOf(faceId) {
      const entry = entries.get(faceId)
      return entry?.status === 'ready' ? entry.resourceId : undefined
    },

    ensure(registry) {
      if (disposed) return
      let changed = false
      for (const font of registry.fonts) {
        const id = idOf(font)
        const existing = entries.get(id)
        const face: FontFaceRecord = { id, family: font.family, label: labelOf(font) }
        if (existing) {
          // Declared again with the same identity: nothing observable moved.
          if (existing.face.family === face.family && existing.face.label === face.label) continue
          existing.face = face
          existing.generation += 1
          existing.status = 'pending'
          existing.cause = undefined
          existing.resourceId = undefined
          existing.inFlight = false
          changed = true
          start(existing)
          continue
        }
        const entry: Entry = { face, status: 'pending', generation: 0, inFlight: false }
        entries.set(id, entry)
        changed = true
        start(entry)
      }
      notify(changed)
    },

    retry(faceId) {
      const entry = entries.get(faceId)
      if (!entry || disposed || entry.status !== 'missing') return false
      entry.generation += 1
      entry.status = 'pending'
      entry.cause = undefined
      entry.inFlight = false
      notify(true)
      start(entry)
      return true
    },

    resolve(span) {
      if (span.fontId !== undefined) {
        const entry = entries.get(span.fontId)
        if (entry) return { faceId: entry.face.id, family: entry.face.family, status: entry.status }
        // Unknown id: named, missing, and never remapped.
        return {
          faceId: span.fontId,
          family: span.fontFamily ?? span.fontId,
          status: 'missing',
        }
      }
      /*
        The compatibility path: a document written before ids existed.

        Matched by family, which is what those documents declared. It is a
        weaker identity — two devices can resolve one family differently — but
        it is the identity the document actually has, and inventing an id for it
        would be worse.
      */
      const family = span.fontFamily
      if (family === undefined) return { ...SYSTEM_FACE, faceId: SYSTEM_FACE.id, status: 'ready' }
      const byFamily = [...entries.values()].find((e) => e.face.family === family)
      if (byFamily) {
        return { faceId: byFamily.face.id, family, status: byFamily.status }
      }
      return { faceId: family, family, status: 'missing' }
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    dispose() {
      disposed = true
      listeners.clear()
    },
  }
}

/**
 * Does a span's declared face agree with the family it stores?
 *
 * Refused rather than reconciled. A span naming face `x` and family `y` is a
 * document that will render differently depending on which field a reader
 * trusts, and picking one silently is how the two drift apart for good.
 *
 * @experimental
 */
export function fontIdentityMismatch(
  store: FontStore,
  span: { fontId?: string; fontFamily?: string },
): string | null {
  if (span.fontId === undefined) return null
  const face = store.faces().find((f) => f.id === span.fontId)
  if (!face) return null
  if (span.fontFamily !== undefined && span.fontFamily !== face.family) {
    return `font ${span.fontId} is family ${face.family}, but the span stores ${span.fontFamily}`
  }
  return null
}

/**
 * A store backed by the provider that measurement and rasterisation use.
 *
 * The only place platform loading appears. `register` installs the typeface
 * into the very `SkTypefaceFontProvider` that `renderDocument` and the text
 * overlay renderer consult, which is what makes `ready` mean "drawable now"
 * rather than "we tried".
 *
 * The system face registers nothing: it *is* the provider's default path, so
 * asking for it is asking for what the engine already falls back to.
 *
 * @experimental
 */
export function createSkiaFontStore(deps: {
  provider: { registerFont(typeface: unknown, family: string): void }
  /** Resolve a font definition's source to bytes the engine can read. */
  loadTypeface(face: FontFaceRecord): Promise<{ typeface: unknown; resourceId: string }>
}): FontStore {
  return createFontStore({
    async load(face) {
      const { typeface, resourceId } = await deps.loadTypeface(face)
      if (!typeface) throw new Error(`no typeface for ${face.family}`)
      return { handle: typeface, resourceId }
    },
    register(face, resource) {
      if (resource.handle === null) return
      deps.provider.registerFont(resource.handle, face.family)
    },
  })
}
