import type { SkImage } from '@shopify/react-native-skia'
import { Skia } from '@shopify/react-native-skia'
import { useCallback, useEffect, useRef, useState } from 'react'
import { runOnJS, runOnUI, useSharedValue, type SharedValue } from 'react-native-reanimated'
import type { Micros } from '@pictor-sdk/video-core'
import { compositionDurationUs, type CompositionClip, type PulledFrame } from './composition'
import { nativeVideoIos } from './native'

/**
 * A composition of clips, decoded and drawn, with every frame's own time.
 *
 * ## Where each half runs, and why it has to
 *
 * The pull is a synchronous TurboModule call, so it happens on the JavaScript
 * thread. The `SkImage` has to be built on the **UI runtime**, because an image
 * built anywhere else draws as nothing — measured in slice 1, with a correct
 * 270×480 image and a blank canvas. So a pull hands a pointer across the
 * boundary and the image is made on the other side.
 *
 * The buffer is then released **immediately after the image exists**, not on
 * the next pull and not when the canvas is finished with it. That is measured
 * too: releasing a buffer whose image was on screen left the picture intact, so
 * Skia does not reference it once the image is built. Releasing on the next
 * pull instead would let buffers pile up — thirty-one of them in four seconds,
 * in the probe that established this.
 *
 * ## Which frame is on screen
 *
 * `frameTimeUs` is the **output frame's own presentation time** in composition
 * time — not the transport's clock. They disagree constantly: the clock moves
 * on while the output is still answering with the last decoded frame, and
 * during a seek it is the position that was *asked for*. Reporting the clock
 * would mean a caller can never tell "the seek landed" from "the seek was
 * requested", which is precisely the question a clip boundary asks.
 *
 * ## Frames from a seek that has been superseded
 *
 * After a seek, `AVPlayerItemVideoOutput` keeps answering with pre-seek frames
 * until it settles, and nothing about those frames says so — the generation
 * belongs to the composition, not to the picture. What identifies them is their
 * own timestamp: until a frame arrives within a frame interval of what was
 * asked for, the seek has not landed and {@link IosComposition.settled} is
 * false. A caller that needs the right picture waits for that rather than for a
 * timer.
 */
export interface IosComposition {
  /** The newest accepted frame, on the UI runtime. */
  frame: SharedValue<SkImage | null>
  /** That frame's own position on the composition timeline. */
  frameTimeUs: SharedValue<Micros>
  /** False while a seek has been asked for and no frame has arrived for it. */
  settled: SharedValue<boolean>
  /** Buffers handed out and not yet given back. Should sit at zero or one. */
  outstanding: SharedValue<number>
  durationUs: Micros
  error: string | null
  play(): void
  pause(): void
  seek(timeUs: Micros): void
}

/** How close a frame has to be to the requested time to count as landed. */
const SETTLE_TOLERANCE_US = 40_000

export function useIosComposition(
  clips: readonly CompositionClip[] | null,
  fps = 30,
): IosComposition {
  const frame = useSharedValue<SkImage | null>(null)
  const frameTimeUs = useSharedValue(0)
  const settled = useSharedValue(true)
  const outstanding = useSharedValue(0)
  const [error, setError] = useState<string | null>(null)
  const [durationUs, setDurationUs] = useState(0)
  const handle = useRef<string | null>(null)
  const wanted = useRef<Micros | null>(null)

  useEffect(() => {
    if (!clips || clips.length === 0) return
    const native = nativeVideoIos()
    if (!native) {
      setError('PictorVideoIos is not installed')
      return
    }
    let opened: string | null = null
    try {
      const result = JSON.parse(native.openComposition(JSON.stringify(clips)))
      if (!result.ok) throw new Error(String(result.error))
      opened = result.handle as string
      handle.current = opened
      setDurationUs(result.durationUs as number)
      setError(null)
    } catch (e) {
      setError(String((e as Error)?.message ?? e))
      return
    }
    return () => {
      handle.current = null
      if (opened) native.close(opened)
    }
  }, [clips])

  useEffect(() => {
    const native = nativeVideoIos()
    if (!native || error) return
    let live = true
    let raf: number | null = null

    const tick = () => {
      if (!live) return
      const open = handle.current
      if (open) {
        const pulled = JSON.parse(native.pullFrame(open)) as PulledFrame
        outstanding.value = pulled.outstanding
        if (pulled.buffer !== 0 && pulled.frameTimeUs >= 0) {
          const target = wanted.current
          const landed =
            target === null ||
            Math.abs(pulled.frameTimeUs - target) <= SETTLE_TOLERANCE_US
          if (landed) {
            wanted.current = null
            /*
              Built on the UI runtime, released as soon as it exists.

              The release goes back through `runOnJS` because it is a
              synchronous TurboModule call and the UI runtime has no business
              making one — and because it must happen *after* the image, which
              is the only ordering this arrangement guarantees.
            */
            runOnUI((pointer: number, timeUs: number) => {
              'worklet'
              const factory = Skia?.Image?.MakeImageFromNativeBuffer
              if (typeof factory !== 'function') return
              const next = factory(BigInt(pointer) as never)
              if (next) {
                const previous = frame.value
                frame.value = next
                frameTimeUs.value = timeUs
                settled.value = true
                previous?.dispose()
              }
              runOnJS(releaseOnJs)(pointer)
            })(pulled.buffer, pulled.frameTimeUs)
          } else {
            // A frame from before the seek. Give the buffer straight back.
            native.releaseFrame(open, pulled.buffer)
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }

    const releaseOnJs = (pointer: number) => {
      const open = handle.current
      if (open) outstanding.value = native.releaseFrame(open, pointer)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      live = false
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [error, frame, frameTimeUs, settled, outstanding])

  const play = useCallback(() => {
    const open = handle.current
    if (open) nativeVideoIos()?.play(open)
  }, [])

  const pause = useCallback(() => {
    const open = handle.current
    if (open) nativeVideoIos()?.pause(open)
  }, [])

  const seek = useCallback(
    (timeUs: Micros) => {
      const open = handle.current
      if (!open) return
      wanted.current = timeUs
      settled.value = false
      nativeVideoIos()?.seek(open, timeUs)
    },
    [settled],
  )

  return {
    frame,
    frameTimeUs,
    settled,
    outstanding,
    durationUs: durationUs || compositionDurationUs(clips ?? []),
    error,
    play,
    pause,
    seek,
  }
}

/** One frame interval, for callers that want the same tolerance. */
export function settleToleranceUs(fps: number): Micros {
  return Math.round(1_000_000 / Math.max(1, fps))
}
