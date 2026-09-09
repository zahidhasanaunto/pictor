import type { AudioProbe, MediaSource } from '@pictor/video-core'
import { probeAudioSource } from '@pictor/video-android'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { audioPickerUnavailable, launchAudioLibrary } from './audioPicker'
import {
  createAudioPicker,
  describeAudioOutcome,
  describeAudioPick,
  type AudioPickOutcome,
  type AudioPickerLaunch,
} from './pickAudio'
import { HOST_LOG_TAG } from './useVideoPicker'

/**
 * Pick a sound and find out what it is, bound to a component's lifetime.
 *
 * Acquisition and probing, and nothing else. Whether the file may join the
 * project — the formats, the room at the playhead, the trim — is
 * `acceptAudioSource`'s decision, in `@pictor/video-core`, because that is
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
  onProbed: (picked: { source: MediaSource; probe: AudioProbe }) => void
  /** Called with a message worth showing. Cancelling does not call this. */
  onError?: (message: string) => void
  /** Injected in tests. Defaults to the host's statically bound picker. */
  launch?: AudioPickerLaunch
  /** Injected in tests. Defaults to the adapter's native probe. */
  probe?: typeof probeAudioSource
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
      Probed before it is offered, always.

      The picker's MIME comes from the file's name as often as from its
      contents, and a container holding only cover art is reported exactly like
      an album track. `acceptAudioSource` refuses to build an item without a
      probe precisely so this step cannot be skipped by a host in a hurry.
    */
    const result = probeFn(outcome.audio.uri)
    if (!mounted.current) return { status: 'stale' }
    setPending(false)

    if (!result.ok) {
      console.log(
        `${HOST_LOG_TAG} audio probe failed for ${describeAudioPick(outcome.audio)}: ${result.reason}`,
      )
      // The reason is diagnostic; what a person sees names their file and says
      // it could not be read. The path never reaches them.
      onError.current?.(`“${outcome.audio.displayName}” could not be read.`)
      return { status: 'failed', message: result.reason }
    }

    console.log(
      `${HOST_LOG_TAG} audio probe: ${describeAudioPick(outcome.audio)} · ` +
        `${Math.round(result.durationUs / 1000)}ms track=${result.hasAudioTrack} seek=${result.seekable}`,
    )
    onProbed.current({
      source: { kind: 'uri', uri: outcome.audio.uri },
      probe: {
        displayName: outcome.audio.displayName,
        // The probe's MIME, not the picker's: one was read from the file and
        // the other from its name.
        mimeType: result.mimeType || outcome.audio.mimeType,
        durationUs: result.durationUs,
        hasAudioTrack: result.hasAudioTrack,
        seekable: result.seekable,
      },
    })
    return outcome
  }, [picker, probeFn])

  const onPress = useCallback(() => {
    press().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.log(`${HOST_LOG_TAG} audio press threw: ${message}`)
      onError.current?.(message)
    })
  }, [press])

  return { pending, press, onPress }
}
