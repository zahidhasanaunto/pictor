import {
  prioritise,
  thumbnailKey,
  thumbnailTimes,
  type Micros,
  type MediaSource,
  type ThumbnailProvider,
  type VisibleRange,
} from '@pictor-sdk/video-core'
import { useEffect, useRef, useState } from 'react'
import { TIMELINE_DIAGNOSTICS, countEvent, countLevel } from './timelineCounters'

/**
 * Fill a clip's strip, in visible-first order, cancelling what scrolls away.
 *
 * The provider is **injected**, never constructed here: this package has no
 * native code and must not acquire any, so a host that installs
 * `@pictor-sdk/video-android` passes its provider in and a host that does not gets
 * an empty strip rather than a crash.
 *
 * Requests are abandoned when the effect re-runs, which happens on every scroll
 * of consequence. Without that, a fast scroll across a long project queues
 * hundreds of decodes for frames that left the screen seconds ago, and the
 * strip fills in the order the user *was* looking rather than the order they
 * are.
 *
 * @experimental
 */

/** @experimental */
export interface UseThumbnailsOptions {
  provider?: ThumbnailProvider
  source: MediaSource
  /** The clip's trimmed window, in source time. */
  startUs: Micros
  endUs: Micros
  /** Spacing between frames, from the strip's pixels-per-second. */
  everyUs: Micros
  widthPx: number
  /** What the user can see, in source time. Decoded first. */
  visible?: VisibleRange
  enabled?: boolean
}

/** Thumbnail images by source time, as they arrive. @experimental */
export type ThumbnailMap = Record<number, unknown>

/** @experimental */
export function useThumbnails(options: UseThumbnailsOptions): {
  times: Micros[]
  images: ThumbnailMap
} {
  const { provider, source, startUs, endUs, everyUs, widthPx, enabled = true } = options
  const [images, setImages] = useState<ThumbnailMap>({})

  // Serialised, so a host that rebuilds its descriptor object every render does
  // not restart every decode. The same reasoning as `thumbnailKey`.
  const sourceKey = JSON.stringify(source)
  const visibleFrom = options.visible?.fromUs ?? startUs
  const visibleTo = options.visible?.toUs ?? endUs

  /** Cleared whenever the clip's window changes, never appended across clips. */
  const held = useRef<ThumbnailMap>({})

  useEffect(() => {
    if (!provider || !enabled || everyUs <= 0 || endUs <= startUs) return
    const controller = new AbortController()
    let live = true

    const times = prioritise(thumbnailTimes({ startUs, endUs, everyUs }), {
      fromUs: visibleFrom,
      toUs: visibleTo,
    })

    void (async () => {
      for (const sourceTimeUs of times) {
        if (!live || controller.signal.aborted) return
        const request = { source, sourceTimeUs, widthPx }
        // A hit returns from the provider's own cache without decoding, so
        // there is nothing to skip here — deduplication belongs to the policy,
        // not to every caller of it.
        if (TIMELINE_DIAGNOSTICS) countLevel('decodes', 1)
        const thumbnail = await provider.request(request, controller.signal)
        if (TIMELINE_DIAGNOSTICS) countLevel('decodes', -1)
        if (!live || controller.signal.aborted) {
          /*
            The generation retired while this was decoding.

            `live` is cleared and the controller aborted by the cleanup, which
            React runs before the next effect — so a completion arriving after a
            layout mutation is discarded here rather than written into `held`,
            and cannot populate whichever clip now occupies this index.
          */
          if (TIMELINE_DIAGNOSTICS) countEvent('lateRejections')
          return
        }
        if (!thumbnail) continue
        held.current = { ...held.current, [sourceTimeUs]: thumbnail.image }
        setImages(held.current)
      }
    })()

    return () => {
      live = false
      controller.abort()
    }
    // `source` is covered by `sourceKey`; depending on the object itself would
    // restart every decode whenever the host re-rendered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, sourceKey, startUs, endUs, everyUs, widthPx, visibleFrom, visibleTo, enabled])

  useEffect(() => {
    held.current = {}
    setImages({})
  }, [sourceKey])

  return { times: thumbnailTimes({ startUs, endUs, everyUs: Math.max(1, everyUs) }), images }
}

/** The identity a strip entry is keyed by. Re-exported for hosts. @experimental */
export { thumbnailKey }
