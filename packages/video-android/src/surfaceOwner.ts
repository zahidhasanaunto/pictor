import { NO_SURFACE } from './playlistSession'

/**
 * Who is allowed to create a presentation surface, and when.
 *
 * There is one external texture in the process, so there is one of these. Not
 * one per hook instance: a hook is remounted by a navigation, a fast refresh or
 * a rotation, and each remount would bring its own lock and its own idea of
 * what is in flight. Two creates then overlap, each registers a generation, and
 * the second overwrites the native handles the first is still holding — the GL
 * texture and `SurfaceTexture` from the first are then unreachable and never
 * released. The symptom is a hook reporting one generation while the adapter
 * has moved on to another, with an abandoned surface in between.
 *
 * ## The generation is native's, and only native's
 *
 * `create()` returns the generation `VideoSurface.register` assigned. This
 * module publishes that number unchanged and keeps no counter of its own — a
 * second counter is a second answer to "which surface is live", and the whole
 * class of bug here is two answers to one question.
 *
 * ## A superseded attempt is retired, not ignored
 *
 * An attempt whose owner went away while it was on the UI runtime still
 * *succeeds*: the texture exists, the `Surface` is registered, Media3 could
 * attach to it. Ignoring its report leaves exactly that — a live, registered
 * surface nobody will ever draw or release. So it is released, on the runtime
 * that owns the GL context, before anything else is started.
 *
 * ## Serialised, and retirement does not unlock
 *
 * A request that arrives while an attempt is unresolved is queued, and
 * backgrounding or unmounting does **not** release the lock: the earlier
 * attempt is still out there on the UI runtime and will still come back. The
 * queue is one deep, because every waiting request wants the same thing.
 *
 * Effects are injected so the interleavings are deterministic in a test rather
 * than a matter of timing on a device.
 *
 * @experimental
 */

/** What native `create()` reports. @experimental */
export interface SurfaceCreateResult {
  ok: boolean
  /** The generation `register` assigned, or 0 on failure. */
  generation: number
  textureId: number
  error: string
}

/** @experimental */
export interface SurfaceOwnerEffects {
  /**
   * Schedule a create on the UI runtime.
   *
   * Must eventually call {@link SurfaceOwner.complete}, whatever happens.
   */
  create(): void
  /**
   * Release a specific generation, on the runtime that owns the GL context.
   *
   * Takes a generation rather than "the current surface" so a late attempt
   * cannot release the surface that replaced it.
   */
  retire(generation: number): void
}

/** @experimental */
export interface SurfaceReadiness {
  /** The live generation, exactly as native reported it. 0 when there is none. */
  generation: number
  /** The last failure, or empty. */
  error: string
}

/** @experimental */
export interface SurfaceOwner {
  readonly readiness: SurfaceReadiness
  /** Whether an attempt is on the UI runtime right now. */
  readonly busy: boolean
  /** Generations created by a superseded attempt and released. Diagnostics. */
  readonly retired: number
  /**
   * Ask for a surface on behalf of `token`.
   *
   * Returns false when the request was queued or refused rather than started.
   */
  request(token: number): boolean
  /** That owner is gone. Does not unlock: an unresolved attempt is still out there. */
  retireOwner(token: number): void
  /** An attempt finished. */
  complete(result: SurfaceCreateResult): void
  /** Adopt a surface that already exists, without creating one. */
  adopt(generation: number, token: number): void
  subscribe(listener: () => void): () => void
  /** Point the owner at the newest caller's effects. */
  useEffects(next: SurfaceOwnerEffects): void
}

/** @experimental */
export function createSurfaceOwner(initial: SurfaceOwnerEffects): SurfaceOwner {
  // Mutable, because the singleton outlives every hook that uses it and each
  // one brings its own closure over the published handle and the texture size.
  // The newest is the right one: they all drive the same native object.
  let effects = initial
  let readiness: SurfaceReadiness = { generation: NO_SURFACE, error: '' }
  let busy = false
  let retired = 0
  /** The owner the in-flight attempt was started for. */
  let activeToken: number | null = null
  /**
   * Whether that owner went away while its attempt was on the UI runtime.
   *
   * A flag rather than a comparison against whoever is current now: a *second*
   * hook asking for a surface does not invalidate the one being built, because
   * they share it. Only the asking owner disappearing does. Comparing against
   * the current token retired a perfectly good surface every time a remount
   * overlapped a create, which is a leak dressed as caution.
   */
  let activeRetired = false
  /** The owner currently entitled to a surface. */
  let currentToken: number | null = null
  /** One waiting request. Every waiter wants the same thing. */
  let queuedToken: number | null = null
  const listeners = new Set<() => void>()

  const emit = () => {
    for (const listener of listeners) listener()
  }

  const publish = (next: SurfaceReadiness) => {
    if (next.generation === readiness.generation && next.error === readiness.error) return
    readiness = next
    emit()
  }

  const start = (token: number) => {
    busy = true
    activeToken = token
    activeRetired = false
    effects.create()
  }

  const owner: SurfaceOwner = {
    get readiness() {
      return readiness
    },
    get busy() {
      return busy
    },
    get retired() {
      return retired
    },

    request(token) {
      currentToken = token
      if (readiness.generation !== NO_SURFACE) return false
      if (busy) {
        queuedToken = token
        return false
      }
      start(token)
      return true
    },

    retireOwner(token) {
      if (activeToken === token) activeRetired = true
      if (currentToken === token) currentToken = null
      if (queuedToken === token) queuedToken = null
      // Deliberately not `busy = false`. The attempt is on the UI runtime and
      // will come back; unlocking here is what lets a second create overlap it.
    },

    adopt(generation, token) {
      currentToken = token
      if (generation === NO_SURFACE) return
      publish({ generation, error: '' })
    },

    complete(result) {
      const wasRetired = activeRetired
      const hasOwner = currentToken !== null
      busy = false
      activeToken = null
      activeRetired = false

      if (result.ok && result.generation > NO_SURFACE) {
        // Superseded means nobody is left who asked for this: the owner that
        // started it retired, or every owner has gone. Not "somebody else asked
        // in the meantime" — they want the same surface.
        const superseded = wasRetired || !hasOwner
        const stale = result.generation < readiness.generation
        if (superseded || stale) {
          // It exists and is registered, so it has to be released rather than
          // forgotten. Releasing by generation means a late attempt cannot take
          // down the surface that replaced it.
          retired += 1
          effects.retire(result.generation)
        } else {
          publish({ generation: result.generation, error: '' })
        }
      } else {
        publish({
          generation: readiness.generation,
          error: result.error || 'surface create failed',
        })
      }

      const next = queuedToken
      queuedToken = null
      // Only if there is still no surface: a queued request that has since been
      // satisfied by the attempt that just finished wants nothing more.
      if (next !== null && readiness.generation === NO_SURFACE && next === currentToken) {
        start(next)
      }
    },

    useEffects(next) {
      effects = next
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }

  return owner
}

/**
 * The process-wide owner, created on first use.
 *
 * A module-level singleton because the thing it guards — the one external
 * texture — is one per process. `resetSurfaceOwnerForTests` exists so a test can
 * start from a known state; nothing in production calls it.
 *
 * @experimental
 */
let singleton: SurfaceOwner | null = null

/** @experimental */
export function surfaceOwner(effects: SurfaceOwnerEffects): SurfaceOwner {
  if (!singleton) singleton = createSurfaceOwner(effects)
  else singleton.useEffects(effects)
  return singleton
}

/** @experimental */
export function resetSurfaceOwnerForTests(): void {
  singleton = null
}

/** Fresh token for a hook instance. Only ever increases. @experimental */
let nextToken = 0

/** @experimental */
export function nextOwnerToken(): number {
  nextToken += 1
  return nextToken
}
