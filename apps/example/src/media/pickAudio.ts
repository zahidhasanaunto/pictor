/**
 * Getting audio off the device, in one place, with nothing swallowed.
 *
 * The sibling of `pickVideos.ts` and deliberately the same shape: every path
 * returns a {@link AudioPickOutcome}, one pick may be in flight at a time, and
 * a result that lands after `dispose()` is dropped rather than dispatched into
 * a screen nobody is looking at. See `pickVideos.ts` for why those rules exist;
 * they were paid for once already.
 *
 * This is **host code**. No `@pictor-sdk/*` package imports a picker or learns what
 * a `content://` URI is.
 *
 * ## What this does *not* decide
 *
 * Whether the file is usable. A picker reports a MIME type from the container's
 * name as often as from its contents, and a `.m4a` holding nothing but cover
 * art is reported exactly like an album track. That question is settled by
 * probing the file and then by `acceptAudioSource`; this module's job ends at
 * handing back a URI and a display name.
 */

/** A picked sound, in the host's terms. */
export interface PickedAudio {
  uri: string
  /** For messages. The picker's own name for the file, never a path. */
  displayName: string
  /** What the platform claimed. Checked downstream, not here. */
  mimeType: string
  /** Present when the picker copied the file; used to size the copy. */
  sizeBytes?: number
}

/** Why a pick ended. Exhaustive on purpose: a host must handle each. */
export type AudioPickOutcome =
  | { status: 'picked'; audio: PickedAudio }
  /** The user backed out. Not an error, and not worth showing. */
  | { status: 'cancelled' }
  /** A pick was already in flight. Nothing was launched. */
  | { status: 'busy' }
  /** No usable picker in this build — typically the native module is absent. */
  | { status: 'unavailable'; message: string }
  /** It launched and failed. */
  | { status: 'failed'; message: string }
  /** It succeeded, but too late to matter. */
  | { status: 'stale' }

/**
 * The subset of `expo-document-picker` this needs, declared structurally so a
 * test can supply its own.
 *
 * `copyToCacheDirectory` is not an optimisation. A picker URI is a grant to
 * *this* activity result and nothing more: it stops resolving once the process
 * is killed, so a project persisted with one reopens with a song that cannot be
 * read. Copying into app-owned cache is what makes the reference outlive the
 * pick.
 */
export interface AudioPickerLaunch {
  (options: {
    type: string[]
    multiple: boolean
    copyToCacheDirectory: boolean
  }): Promise<{
    canceled: boolean
    assets?:
      | readonly {
          uri: string
          name?: string | null
          mimeType?: string | null
          size?: number | null
        }[]
      | null
  }>
}

/**
 * The MIME filter handed to the picker.
 *
 * A hint, not a guarantee — the system picker treats it as advice and a user
 * can usually reach "browse everything" from inside it. The real refusal is
 * `acceptAudioSource`, which sees what the file turned out to be.
 */
export const AUDIO_PICKER_TYPES: readonly string[] = ['audio/*']

/** @see createAudioPicker */
export interface AudioPicker {
  readonly pending: boolean
  /** Open the picker. Never rejects. */
  pick(): Promise<AudioPickOutcome>
  /** Stop caring about a result still in flight. */
  dispose(): void
}

export interface AudioPickerOptions {
  /** The platform call, bound by the host at initialisation. */
  launch?: AudioPickerLaunch
  /** Shown when `launch` is absent. */
  unavailableMessage?: string
  /** Tagged host logging. Receives shapes, never URIs. */
  log?: (message: string) => void
}

/** A picker that reports rather than throws. @see AudioPickOutcome */
export function createAudioPicker(options: AudioPickerOptions = {}): AudioPicker {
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

    async pick(): Promise<AudioPickOutcome> {
      if (pending) {
        log('audio pick refused: one already in flight')
        return { status: 'busy' }
      }

      // Supplied, never imported here: Expo registers its activity launcher
      // when the module is created, and Android only allows that before the
      // Activity is RESUMED. See `audioPicker.ts`.
      const launch = options.launch
      if (!launch) {
        const message = options.unavailableMessage ?? 'no audio picker available'
        log(`audio pick unavailable: ${message}`)
        return { status: 'unavailable', message }
      }

      pending = true
      log('audio pick launching')
      try {
        const result = await launch({
          type: [...AUDIO_PICKER_TYPES],
          // One song per trip. Adding several at once would need a placement
          // rule for the second and third, and there is exactly one playhead.
          multiple: false,
          copyToCacheDirectory: true,
        })

        if (disposed) {
          log('audio pick resolved after dispose; dropping')
          return { status: 'stale' }
        }
        if (result.canceled) {
          log('audio pick cancelled')
          return { status: 'cancelled' }
        }

        const asset = (result.assets ?? [])[0]
        if (!asset || typeof asset.uri !== 'string' || asset.uri.length === 0) {
          // Not cancelled and not a file either. Reported rather than treated
          // as a cancel, because a picker that returns nothing is a fault.
          log('audio pick returned no asset')
          return { status: 'failed', message: 'the picker returned nothing' }
        }

        const audio: PickedAudio = {
          uri: asset.uri,
          displayName: (asset.name ?? '').trim() || 'the selected file',
          mimeType: asset.mimeType ?? '',
          ...(typeof asset.size === 'number' ? { sizeBytes: asset.size } : {}),
        }
        log(`audio pick returned ${describeAudioPick(audio)}`)
        return { status: 'picked', audio }
      } catch (error) {
        const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        log(`audio pick failed: ${message}`)
        return { status: 'failed', message }
      } finally {
        pending = false
      }
    },
  }
}

/**
 * What a pick is, without saying which file.
 *
 * Scheme, MIME and size — never the URI or the display name. Both carry the
 * user's own words for their own files, and neither belongs in logcat.
 */
export function describeAudioPick(audio: PickedAudio): string {
  const scheme = audio.uri.slice(0, Math.max(0, audio.uri.indexOf(':')))
  const size = audio.sizeBytes === undefined ? 'size?' : `${Math.round(audio.sizeBytes / 1024)}KB`
  return `${scheme || '?'}: ${audio.mimeType || 'mime?'} · ${size}`
}

/**
 * A sentence for a screen's error slot, or null when there is nothing to say.
 *
 * Cancelling is not a failure and `stale` happened after anyone stopped
 * looking, so neither produces a message.
 */
export function describeAudioOutcome(outcome: AudioPickOutcome): string | null {
  switch (outcome.status) {
    case 'picked':
    case 'cancelled':
    case 'stale':
      return null
    case 'busy':
      return 'A picker is already open.'
    case 'unavailable':
      return `Audio picker unavailable — ${outcome.message}`
    case 'failed':
      return `Audio picker failed — ${outcome.message}`
  }
}
