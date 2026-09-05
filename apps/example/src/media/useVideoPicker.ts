import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { imagePickerUnavailable, launchImageLibrary } from './imagePicker'
import {
  createVideoPicker,
  describeOutcome,
  type PickOutcome,
  type PickedVideo,
  type PickerLaunch,
} from './pickVideos'

/**
 * The picker, bound to a component's lifetime.
 *
 * `press` is what an `onPress` should call. It **awaits and routes** — there is
 * no path where a rejected promise leaves the screen. An unobserved
 * `void pick()` is how a failing picker *would* look like a dead button; see
 * `pickVideos.ts` on why that is a class of failure closed rather than a
 * specific one diagnosed.
 *
 * On unmount the picker is disposed, so a result that lands afterwards reports
 * `'stale'` and adds nothing.
 */

/** Everything the host prints goes through here, so it can be found in logcat. */
export const HOST_LOG_TAG = '[pictor.host]'

export interface UseVideoPickerOptions {
  /** Called with what the user chose. Only ever called while mounted. */
  onPicked: (videos: PickedVideo[]) => void
  /** Called with a message worth showing. Cancelling does not call this. */
  onError?: (message: string) => void
  /**
   * Injected in tests. Defaults to the host's statically bound picker.
   *
   * The default is resolved at module initialisation rather than on press: see
   * `imagePicker.ts` for why a press-time import cannot work on Android.
   */
  launch?: PickerLaunch
}

export interface VideoPickerBinding {
  /** True while the system UI is up: disable the control. */
  pending: boolean
  /**
   * Open the picker and resolve with what happened. Never rejects.
   *
   * Returned as a promise so a caller *can* await it; an `onPress` should use
   * {@link VideoPickerBinding.onPress} instead, which observes it.
   */
  press: () => Promise<PickOutcome>
  /**
   * A `Pressable`'s `onPress`, with the rejection explicitly routed.
   *
   * `onPress={() => void press()}` discards the promise: a rejection there is
   * an unhandled rejection and the button silently does nothing. This catch is
   * the belt to `press`'s braces — it should be unreachable, and if it is ever
   * reached the message is on screen rather than nowhere.
   */
  onPress: () => void
}

export function useVideoPicker(options: UseVideoPickerOptions): VideoPickerBinding {
  const [pending, setPending] = useState(false)
  const mounted = useRef(true)

  const onPicked = useRef(options.onPicked)
  onPicked.current = options.onPicked
  const onError = useRef(options.onError)
  onError.current = options.onError

  const picker = useMemo(
    () =>
      createVideoPicker({
        launch: options.launch ?? launchImageLibrary ?? undefined,
        unavailableMessage: imagePickerUnavailable ?? undefined,
        // console.log reaches logcat from the release build, which is what
        // makes a picker failure diagnosable on a device with no debugger.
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

  const press = useCallback(async (): Promise<PickOutcome> => {
    setPending(true)
    // `pick` is documented never to reject, and this catch is here anyway: the
    // whole point of this file is that no path from a press ends in an
    // unobserved rejection, and that has to hold even if `pick` is changed.
    let outcome: PickOutcome
    try {
      outcome = await picker.pick()
    } catch (error) {
      outcome = {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }
      console.log(`${HOST_LOG_TAG} pick threw: ${outcome.message}`)
    }

    if (!mounted.current) return { status: 'stale' }
    setPending(false)

    if (outcome.status === 'picked') {
      onPicked.current(outcome.videos)
    } else {
      const message = describeOutcome(outcome)
      if (message) onError.current?.(message)
    }
    return outcome
  }, [picker])

  const onPress = useCallback(() => {
    press().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.log(`${HOST_LOG_TAG} press rejected: ${message}`)
      if (mounted.current) onError.current?.(`Picker failed — ${message}`)
    })
  }, [press])

  return { pending, press, onPress }
}
