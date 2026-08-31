import type { MediaMetadata } from '@pictor/video-core'

/**
 * Getting video off the device, in one place, with nothing swallowed.
 *
 * This is **host code**. Pictor's packages never import a picker, never see a
 * platform asset shape, and never learn what a `content://` URI is; a host hands
 * them `{ kind: 'uri', uri }` and metadata, and this is where that translation
 * happens. Two screens needed it, so it lives here rather than twice.
 *
 * ## Everything is an outcome, nothing is an exception
 *
 * `launchImageLibraryAsync` can reject — the native module missing, an activity
 * that never returns, an option shape the installed version does not know — and
 * the previous code called it from `void pick()`, which discards the promise.
 * A rejection there is an unhandled rejection: no clip, no error, no log, a
 * button that does nothing. So every path here returns a {@link PickOutcome},
 * and the one place that can still throw is wrapped.
 *
 * **This fixed a class of silent failure, not a diagnosed one.** The discarded
 * promise is a defect visible by reading the code, and it is genuinely fixed.
 * But no original rejection was ever captured: the picker was not observed
 * failing before the rewrite, and it has not been observed failing since, so
 * whether that path was ever taken is unknown. It is equally possible nothing
 * ever rejected and the reported fault lay elsewhere. What changed for certain
 * is that a failure can now be seen — which is the part that was missing, and
 * the reason a diagnosis was impossible in the first place.
 *
 * ## One picker at a time
 *
 * A second press while the system UI is up gets `'busy'` and does not launch
 * anything. Two overlapping activity results would resolve in whatever order
 * they liked, and the second would add its clips on top of the first.
 *
 * ## Results that arrive too late are dropped
 *
 * `dispose()` marks the picker dead. A result that lands afterwards — the screen
 * unmounted while the picker was open — comes back as `'stale'` and adds
 * nothing. Without it, a promise resolving after unmount dispatches into a store
 * the screen no longer shows.
 */

/** A picked video, in Pictor's terms rather than the platform's. */
export interface PickedVideo {
  uri: string
  metadata: MediaMetadata
}

/** Why a pick ended. Exhaustive on purpose: a host must handle each. */
export type PickOutcome =
  /** The user chose at least one video. */
  | { status: 'picked'; videos: PickedVideo[] }
  /** The user backed out. Not an error, and not worth showing. */
  | { status: 'cancelled' }
  /** A pick was already in flight. Nothing was launched. */
  | { status: 'busy' }
  /** The picker is not usable at all — typically the native module is absent. */
  | { status: 'unavailable'; message: string }
  /** It launched and failed. */
  | { status: 'failed'; message: string }
  /** It succeeded, but too late to matter. */
  | { status: 'stale' }

/**
 * The subset of `expo-image-picker` this needs.
 *
 * Declared structurally so the picker can be injected in a test. The option
 * names are the ones `expo-image-picker@17` accepts: `mediaTypes` takes an
 * array of `MediaType` strings in this version — `MediaTypeOptions` is
 * deprecated and warns — and `selectionLimit` applies only when
 * `allowsMultipleSelection` is on.
 */
export interface PickerLaunch {
  (options: {
    mediaTypes: string[]
    allowsMultipleSelection: boolean
    selectionLimit: number
  }): Promise<{
    canceled: boolean
    assets?:
      | readonly {
          uri: string
          width?: number | null
          height?: number | null
          duration?: number | null
          mimeType?: string | null
        }[]
      | null
  }>
}

/** How many clips one trip to the picker may add. */
export const SELECTION_LIMIT = 8

/**
 * What a picked URI is, without saying which one.
 *
 * Scheme, MIME and length. A picker URI embeds an id and sometimes a display
 * name, and neither belongs in a log, a screenshot or a bug report — the shape
 * is what matters for diagnosis, never the identity.
 */
export function describeUri(uri: string, mime?: string | null): string {
  const scheme = uri.slice(0, Math.max(0, uri.indexOf(':')))
  return `${scheme || '?'}: ${mime ?? 'mime?'} · ${uri.length} chars`
}

/** @see createVideoPicker */
export interface VideoPicker {
  /** Whether the system UI is up. */
  readonly pending: boolean
  /** Open the picker. Never rejects. */
  pick(): Promise<PickOutcome>
  /** Stop caring about a result still in flight. */
  dispose(): void
}

export interface VideoPickerOptions {
  /** The platform call. Defaults to `expo-image-picker`, imported lazily. */
  launch?: PickerLaunch
  /** Tagged host logging. Receives no URIs, only shapes. */
  log?: (message: string) => void
}

/**
 * A picker that reports rather than throws.
 *
 * @see PickOutcome for every way a pick can end.
 */
export function createVideoPicker(options: VideoPickerOptions = {}): VideoPicker {
  const log = options.log ?? (() => {})
  let pending = false
  let disposed = false

  return {
    get pending() {
      return pending
    },

    dispose() {
      disposed = true
    },

    async pick(): Promise<PickOutcome> {
      if (pending) {
        log('pick refused: one already in flight')
        return { status: 'busy' }
      }

      let launch = options.launch
      if (!launch) {
        try {
          // Imported here, not at module scope. `expo-image-picker` resolves its
          // native module the moment it is imported, so a missing module would
          // otherwise take down the whole screen at import time with a stack
          // that names React, not the picker.
          type Module = {
            launchImageLibraryAsync?: unknown
            default?: { launchImageLibraryAsync?: unknown }
          }
          const module: Module = await import('expo-image-picker')
          // Both shapes checked: Metro's interop for a CommonJS-compiled ESM
          // module sometimes puts the exports under `default`, and the
          // difference between the two is a working button and an error
          // message — not something to leave to luck.
          const found =
            typeof module.launchImageLibraryAsync === 'function'
              ? module.launchImageLibraryAsync
              : typeof module.default?.launchImageLibraryAsync === 'function'
                ? module.default.launchImageLibraryAsync
                : null
          if (!found) {
            const message = 'expo-image-picker has no launchImageLibraryAsync'
            log(`pick unavailable: ${message}`)
            return { status: 'unavailable', message }
          }
          launch = found as PickerLaunch
        } catch (error) {
          const message = describeError(error)
          log(`pick unavailable: ${message}`)
          return { status: 'unavailable', message }
        }
      }

      pending = true
      log('pick launching')
      try {
        const result = await launch({
          mediaTypes: ['videos'],
          allowsMultipleSelection: true,
          selectionLimit: SELECTION_LIMIT,
        })

        if (disposed) {
          log('pick resolved after dispose; dropping')
          return { status: 'stale' }
        }
        if (result.canceled) {
          log('pick cancelled')
          return { status: 'cancelled' }
        }

        const assets = result.assets ?? []
        const videos = assets.map((asset) => ({
          uri: asset.uri,
          metadata: {
            // `ImagePickerAsset.duration` is milliseconds; Pictor is
            // microseconds. A thousandfold, not a millionfold — the wrong one
            // makes every clip a thousand times too long, which reads as a
            // broken timeline rather than a unit mistake.
            duration: asset.duration ? Math.round(asset.duration * 1000) : undefined,
            size:
              asset.width && asset.height
                ? { width: asset.width, height: asset.height }
                : undefined,
          } satisfies MediaMetadata,
        }))
        log(
          `pick returned ${videos.length}: ` +
            assets.map((a) => describeUri(a.uri, a.mimeType)).join(' | '),
        )
        return { status: 'picked', videos }
      } catch (error) {
        const message = describeError(error)
        log(`pick failed: ${message}`)
        return { status: 'failed', message }
      } finally {
        pending = false
      }
    },
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

/**
 * A one-line explanation for a screen's error slot, or null when there is
 * nothing worth saying.
 *
 * Cancelling is not a failure and `stale` happened after anyone stopped
 * looking, so neither produces a message.
 */
export function describeOutcome(outcome: PickOutcome): string | null {
  switch (outcome.status) {
    case 'picked':
    case 'cancelled':
    case 'stale':
      return null
    case 'busy':
      return 'A picker is already open.'
    case 'unavailable':
      return `Picker unavailable — ${outcome.message}`
    case 'failed':
      return `Picker failed — ${outcome.message}`
  }
}
