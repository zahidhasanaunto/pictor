import type { AudioProbe, MediaSource } from '@pictor-sdk/video-core'
import {
  ingestManagedSource,
  probeAudioSource,
  releaseManagedSource,
} from '@pictor-sdk/video-android'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { audioPickerUnavailable, launchAudioLibrary } from './audioPicker'
import {
  createAudioPicker,
  describeAudioOutcome,
  type AudioPickOutcome,
  type AudioPickerLaunch,
} from './pickAudio'
import { HOST_LOG_TAG } from './useVideoPicker'
import { ingestPickedAudio, unwindManagedAudio } from './ingestAudio'

/**
 * Pick a sound and find out what it is, bound to a component's lifetime.
 *
 * Acquisition and probing, and nothing else. Whether the file may join the
 * project — the formats, the room at the playhead, the trim — is
 * `acceptAudioSource`'s decision, in `@pictor-sdk/video-core`, because that is
 * product policy and a host does not get to have its own copy of it.
 *
 * So this hands back a `{ source, probe }` pair and the screen dispatches. The
 * split is the same one the host boundary draws everywhere else: the host
 * acquires media and answers questions only native code can answer; the library
 * decides what the answers mean.
 */

export interface UseAudioPickerOptions {
  /**
   * Called with a probed sound, while mounted.
   *
   * Receiving this is not permission to add it — pass both to
   * `acceptAudioSource`, which may still refuse.
   */
  onProbed: (picked: {
    /** The durable copy's URI. Safe to persist; the pick's URI is not. */
    source: MediaSource
    probe: AudioProbe
    /**
     * The managed source behind it.
     *
     * `unwind` releases it, and only if this call created it. A caller that
     * refuses the item must call it; a caller that accepts must not.
     */
    managed: { token: string; byteLength: number; unwind: () => void }
  }) => void
  /** Called with a message worth showing. Cancelling does not call this. */
  onError?: (message: string) => void
  /** Injected in tests. Defaults to the host's statically bound picker. */
  launch?: AudioPickerLaunch
  /** Injected in tests. Defaults to the adapter's native probe. */
  probe?: typeof probeAudioSource
  /** Injected in tests. Defaults to the adapter's durable copy. */
  ingest?: typeof ingestManagedSource
  /** Injected in tests. Defaults to the adapter's release. */
  release?: typeof releaseManagedSource
}

export interface AudioPickerBinding {
  /** True while the system UI is up, or while a probe is running. */
  pending: boolean
  /** Open the picker and resolve with what happened. Never rejects. */
  press: () => Promise<AudioPickOutcome>
  /** A `Pressable`'s `onPress`, with the rejection explicitly routed. */
  onPress: () => void
}

export function useAudioPicker(options: UseAudioPickerOptions): AudioPickerBinding {
  const [pending, setPending] = useState(false)
  const mounted = useRef(true)

  const onProbed = useRef(options.onProbed)
  onProbed.current = options.onProbed
  const onError = useRef(options.onError)
  onError.current = options.onError
  const probeFn = options.probe ?? probeAudioSource
  const ingestFn = options.ingest ?? ingestManagedSource
  const releaseFn = options.release ?? releaseManagedSource

  const picker = useMemo(
    () =>
      createAudioPicker({
        launch: options.launch ?? launchAudioLibrary ?? undefined,
        unavailableMessage: audioPickerUnavailable ?? undefined,
        log: (message) => console.log(`${HOST_LOG_TAG} ${message}`),
      }),
    [options.launch],
  )

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      picker.dispose()
    }
  }, [picker])

  const press = useCallback(async (): Promise<AudioPickOutcome> => {
    setPending(true)
    let outcome: AudioPickOutcome
    try {
      outcome = await picker.pick()
    } catch (error) {
      // `pick` is documented never to reject. This is the belt to its braces:
      // the whole point of these two files is that no press ends in an
      // unobserved rejection, and that must hold even if `pick` changes.
      outcome = {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }
      console.log(`${HOST_LOG_TAG} audio pick threw: ${outcome.message}`)
    }

    if (!mounted.current) return { status: 'stale' }

    if (outcome.status !== 'picked') {
      setPending(false)
      const message = describeAudioOutcome(outcome)
      if (message) onError.current?.(message)
      return outcome
    }

    /*
      Copied, probed, and only then offered. See `ingestAudio.ts` — the order is
      the content, and it lives there so it can be tested without a renderer.
    */
    const ingested = ingestPickedAudio(outcome.audio, {
      ingest: ingestFn,
      probe: probeFn,
      log: (message) => console.log(`${HOST_LOG_TAG} ${message}`),
    })
    if (!mounted.current) {
      // Unmounted mid-ingest. Nothing will ever hold this copy, so it goes now
      // rather than waiting for a sweep that may be a session away.
      if (ingested.status === 'failed') unwindManagedAudio(ingested.managed ?? null, releaseFn)
      else unwindManagedAudio(ingested.managed, releaseFn)
      return { status: 'stale' }
    }
    setPending(false)

    if (ingested.status === 'failed') {
      unwindManagedAudio(ingested.managed ?? null, releaseFn)
      onError.current?.(ingested.userMessage)
      return { status: 'failed', message: ingested.message }
    }

    onProbed.current({
      source: ingested.source,
      probe: ingested.probe,
      managed: {
        token: ingested.managed.token,
        byteLength: ingested.managed.byteLength,
        unwind: () => unwindManagedAudio(ingested.managed, releaseFn),
      },
    })
    return outcome
  }, [picker, probeFn, ingestFn, releaseFn])

  const onPress = useCallback(() => {
    press().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.log(`${HOST_LOG_TAG} audio press threw: ${message}`)
      onError.current?.(message)
    })
  }, [press])

  return { pending, press, onPress }
}
