/**
 * Video Playback Lab — the Video M2B single-clip proof.
 *
 * One local H.264/AAC MP4 played by `@pictor/video-android`, with its own audio
 * as the authoritative clock.
 *
 * **Nothing in the frame path touches React.** The presented image is written
 * to a Reanimated shared value that Skia reads on the UI thread, so a new frame
 * re-renders the canvas and nothing else. An earlier version called `setState`
 * every tick; that re-rendered the whole screen 30–60 times a second, starved
 * the JS thread, throttled the rate at which frames could be drained from the
 * decoder, and left video **1.2 s behind audio**. The black canvas and the lag
 * were the same defect wearing two hats.
 *
 * Diagnostics are sampled at 4 Hz, deliberately off the frame path.
 */
import {
  AndroidVideoPlayer,
  createMemoryGuard,
  installNativeBinding,
  describeTrip,
  observeMemory,
  RETIRE_LAG_TICKS,
  type DriftReport,
  type MemoryGuard,
  type SyncReport,
} from '@pictor/video-android'
import {
  AlphaType,
  Canvas,
  ColorType,
  Image as SkiaImage,
  Rect,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { runOnUI, useFrameCallback, useSharedValue } from 'react-native-reanimated'

const SOURCE = 'android.resource://dev.pictor.example/raw/clipa'
/** Five minutes, for the endurance gates. Ten seconds is not enough data. */
const SOURCE_LONG = 'android.resource://dev.pictor.example/raw/cliplong'
const SEC = 1_000_000
const STAGE = { width: 236, height: 420 }

interface Readout {
  positionUs: number
  driftUs: number
  driftMaxUs: number
  shownPtsUs: number
  hasFrame: boolean
  decoded: number
  acquired: number
  presented: number
  dropped: number
  retired: number
  outstanding: number
  outstandingMax: number
  p50: number
  p90: number
  p95: number
  p99: number
  ticks: number
  paced: number
  decoderPositionUs: number
  lastQueuedPtsUs: number
  ptsSource: string
  imagesAcquired: number
  imagesClosed: number
  buffersAcquired: number
  buffersReleased: number
  outputBuffersReleased: number
  heldCount: number
  nativeHeapBytes: number
  skCreated: number
  skDisposed: number
  seek: string
  decouple: string
  drift: DriftReport | null
  sync: SyncReport | null
}

const EMPTY = {
  positionUs: 0, driftUs: 0, driftMaxUs: 0, shownPtsUs: 0, hasFrame: false,
  decoded: 0, acquired: 0, presented: 0, dropped: 0, retired: 0,
  outstanding: 0, outstandingMax: 0, p50: 0, p90: 0, p95: 0, p99: 0, ticks: 0,
  paced: 0, decoderPositionUs: 0, lastQueuedPtsUs: 0, ptsSource: 'none', imagesAcquired: 0, imagesClosed: 0, buffersAcquired: 0,
  buffersReleased: 0, outputBuffersReleased: 0, heldCount: 0, nativeHeapBytes: 0,
  skCreated: 0, skDisposed: 0, seek: '—', decouple: '—', drift: null, sync: null,
} satisfies Readout

export function VideoPlaybackLab() {
  const player = useRef<AndroidVideoPlayer | null>(null)
  const raf = useRef<number | null>(null)
  const ticks = useRef(0)
  const driftMax = useRef(0)
  const outstandingMax = useRef(0)
  /** Live position/drift, written by the tick and read by the 4 Hz sampler. */
  const livePosition = useRef(0)
  const liveDrift = useRef(0)
  const liveShownPts = useRef(0)
  const liveHasFrame = useRef(false)
  /** SkImages awaiting disposal, on the same lag the ring uses for buffers. */
  const pendingDispose = useRef<Array<{ image: SkImage; tick: number }>>([])

  /** The only channel between playback and the screen. Read on the UI thread. */
  const currentFrame = useSharedValue<SkImage | null>(null)

  /**
   * The buffer address awaiting conversion, as a decimal string.
   *
   * The `SkImage` is built **on the UI thread**, not here. A GPU-backed image
   * is bound to the context of the thread that created it; built on the JS
   * thread it draws nothing at all — no error, just a black canvas — and
   * `makeNonTextureImage()` cannot rescue it there either, because there is no
   * render context to copy out of. Skia's own `useVideo` does all of this
   * inside a UI-thread worklet for the same reason.
   *
   * A string rather than a BigInt because shared values do not carry BigInt.
   *
   * This conversion is rendering work and belongs in `@pictor/video-skia` when
   * that package exists; it sits here only because it does not yet.
   */
  const pendingPointer = useSharedValue<string | null>(null)
  /** Stage and SkImage ledgers, readable from the worklet. */
  const displayStage = useSharedValue(5)
  /** Where the UI-runtime call reported it ran. Written from the worklet. */
  const bindingResult = useSharedValue('')
  const created = useSharedValue(0)
  const disposed = useSharedValue(0)

  useFrameCallback(() => {
    'worklet'
    const pointer = pendingPointer.value
    if (pointer === null) return
    pendingPointer.value = null
    // No copy. This runs on the render thread, so the GPU-backed image is
    // already in the right context — and copying every frame out to the CPU
    // cost ~8 MB per frame and killed the process on native heap inside a
    // minute. The image references the buffer, which the ring keeps leased.
    const image = Skia.Image.MakeImageFromNativeBuffer(BigInt(pointer))
    created.value += 1
    if (displayStage.value < 5) {
      // Stage 4: import and dispose without ever displaying, so Skia's import
      // path is exercised with nothing retained by the scene graph.
      image.dispose()
      disposed.value += 1
      return
    }
    const previous = currentFrame.value
    currentFrame.value = image
    // Safe here and only here: this is the thread that draws, so nothing can
    // be mid-draw with the image we are replacing.
    if (previous) {
      previous.dispose()
      disposed.value += 1
    }
  })

  /**
   * Diagnostic, not architecture.
   *
   * Skia's own `useVideo` builds its `SkImage` inside a UI-thread worklet. Ours
   * is built on the JS thread and written to a shared value, and a black canvas
   * is consistent with both "the image is bad" and "a JS-thread image does not
   * reach the UI thread". Holding the first frame in React state as well tells
   * the two apart in one build: if this draws and the shared value does not,
   * the image is fine and propagation is the problem.
   */
  const [probeImage, setProbeImage] = useState<SkImage | null>(null)

  /**
   * Isolation stage. Debug-only.
   *
   * 1 audio · 2 decode without render · 3 acquire+close natively · 4 import to
   * Skia and dispose without displaying · 5 present through the ring · 6 pause
   * on one frame. Stages 4 and 6 are honoured here; 1–3 natively.
   */
  const stage = useRef(5)
  const guard = useRef<MemoryGuard>(createMemoryGuard())
  const skCreated = useRef(0)
  const skDisposed = useRef(0)

  const [readout, setReadout] = useState<Readout>(EMPTY)
  const [status, setStatus] = useState('idle')
  const [info, setInfo] = useState('')

  /**
   * Dispose images the renderer has certainly finished with.
   *
   * The same rule the ring applies to buffers: an image is not dead because a
   * newer one exists, only because enough ticks have passed that the renderer
   * cannot still be drawing it.
   */
  const sweep = useCallback((tick: number, force = false) => {
    const keep: Array<{ image: SkImage; tick: number }> = []
    for (const entry of pendingDispose.current) {
      if (force || tick - entry.tick >= RETIRE_LAG_TICKS) entry.image.dispose()
      else keep.push(entry)
    }
    pendingDispose.current = keep
  }, [])

  const step = useCallback(() => {
    const p = player.current
    if (!p) return
    try {
      const tick = ++ticks.current
      const result = p.tick()
      if (result.changed && result.frame) {
        // Hand the address over; the UI thread makes the image.
        pendingPointer.value = result.frame.pointer.toString()
      }
      sweep(tick)
      livePosition.current = result.positionUs
      liveDrift.current = result.driftUs
      liveShownPts.current = result.frame?.ptsUs ?? 0
      liveHasFrame.current = result.frame !== null
      if (result.frame) driftMax.current = Math.max(driftMax.current, Math.abs(result.driftUs))
    } catch (error) {
      setStatus(`tick failed: ${String(error).slice(0, 140)}`)
      return
    }
    raf.current = requestAnimationFrame(step)
  }, [pendingPointer, sweep])

  // Diagnostics, off the frame path. 4 Hz is enough to read and cheap enough
  // that it cannot become the thing it is measuring.
  useEffect(() => {
    const id = setInterval(() => {
      const p = player.current
      if (!p) return
      const s = p.stats()
      outstandingMax.current = Math.max(outstandingMax.current, s.outstanding)
      skCreated.current = created.value
      skDisposed.current = disposed.value
      p.countSkImage(0, 0)

      // The cutoff. Debug-only, and deliberately ahead of anything that would
      // put the device under pressure — an earlier revision let the low-memory
      // killer reclaim from other applications before this existed.
      guard.current = observeMemory(guard.current, s.nativeHeapBytes)
      const trip = describeTrip(guard.current)
      if (trip) {
        teardown()
        setStatus(`STOPPED: ${trip}`)
        return
      }
      setReadout((prev) => ({
        ...prev,
        decoded: s.decoded,
        acquired: s.acquired,
        presented: s.presented,
        dropped: s.dropped,
        retired: s.retired,
        outstanding: s.outstanding,
        outstandingMax: outstandingMax.current,
        p50: s.decodeP50Us, p90: s.decodeP90Us, p95: s.decodeP95Us, p99: s.decodeP99Us,
        driftMaxUs: driftMax.current,
        positionUs: livePosition.current,
        driftUs: liveDrift.current,
        shownPtsUs: liveShownPts.current,
        hasFrame: liveHasFrame.current,
        ticks: ticks.current,
        paced: s.paced,
        decoderPositionUs: s.decoderPositionUs,
        lastQueuedPtsUs: s.lastQueuedPtsUs,
        ptsSource: s.ptsSource,
        imagesAcquired: s.imagesAcquired,
        imagesClosed: s.imagesClosed,
        buffersAcquired: s.buffersAcquired,
        buffersReleased: s.buffersReleased,
        outputBuffersReleased: s.outputBuffersReleased,
        heldCount: s.heldCount,
        nativeHeapBytes: s.nativeHeapBytes,
        skCreated: skCreated.current,
        skDisposed: skDisposed.current,
        seek: `${(s.seekTargetUs / SEC).toFixed(2)}s applied=${s.seekApplied} fed=${s.seekInputFed} out=${(s.seekFirstOutputPtsUs / SEC).toFixed(2)}s`,
        decouple: `${s.outputWhilePaced}/${s.outputCallbacks} out-while-paced · retained ${s.retainedInput} · lead ${(s.leadBudgetUs / 1000).toFixed(0)}ms ${p.leadFitsRing(s.leadBudgetUs) ? 'fits' : 'OVER RING'}${s.lastError ? ' · ' + s.lastError : ''}`,
        drift: p.driftReport(),
        sync: p.syncReport(),
      }))
    }, 250)
    return () => clearInterval(id)
    // Deliberately once. `created`/`disposed` are shared values read through a
    // stable box, and `teardown` is stable for the component's life; listing
    // them would restart the sampler on every render, which is the one thing a
    // diagnostic that must not perturb its subject cannot do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const teardown = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current)
    raf.current = null
    const live = currentFrame.value
    currentFrame.value = null
    // The player releases its buffers; our images must go too, and only after
    // the canvas has been told there is nothing to draw.
    if (live) pendingDispose.current.push({ image: live, tick: ticks.current })
    sweep(ticks.current, true)
    player.current?.release()
    player.current = null
  }, [currentFrame, sweep])

  useEffect(() => teardown, [teardown])

  const prepare = useCallback((uri: string = SOURCE) => {
    try {
      teardown()
      driftMax.current = 0
      outstandingMax.current = 0
      ticks.current = 0
      const p = AndroidVideoPlayer.prepare(uri)
      player.current = p
      setInfo(
        `${p.info.width}x${p.info.height} @${p.info.fps}fps · ${(p.info.durationUs / SEC).toFixed(2)}s · audio ${p.info.hasAudio ? `${p.info.sampleRate}Hz` : 'none'}`,
      )
      // Paint the predecoded first frame immediately, before anything plays.
      const first = p.tick()
      if (first.frame) pendingPointer.value = first.frame.pointer.toString()
      setProbeImage(null)
      setStatus('prepared')
      raf.current = requestAnimationFrame(step)
    } catch (error) {
      setStatus(`prepare failed: ${String(error).slice(0, 160)}`)
    }
  }, [pendingPointer, step, teardown])

  const act = (label: string, fn: () => void) => () => {
    try {
      fn()
      setStatus(label)
    } catch (error) {
      setStatus(`${label} failed: ${String(error).slice(0, 140)}`)
    }
  }

  /**
   * Draw a known-good image through `MakeImageFromNativeBuffer`.
   *
   * The decoder's frames construct without error and draw nothing, which is
   * consistent with two very different causes: the call path cannot draw at
   * all, or our decoder's buffer is in a format Skia cannot sample. This is the
   * same call with a buffer whose provenance is not in doubt — a blue square
   * Skia itself produced. If it draws and the decoder's frames do not, the
   * limitation is specific to `ImageFormat.PRIVATE` codec output.
   */
  const probe = useCallback(() => {
    try {
      const surface = Skia.Surface.MakeOffscreen(64, 64)!
      const paint = Skia.Paint()
      paint.setColor(Skia.Color('#3366ff'))
      surface.getCanvas().drawRect({ x: 0, y: 0, width: 64, height: 64 }, paint)
      surface.flush()
      const snapshot = surface.makeImageSnapshot()
      const buffer = Skia.NativeBuffer.MakeFromImage(snapshot)
      const viaBuffer = Skia.Image.MakeImageFromNativeBuffer(buffer)
      setProbeImage(viaBuffer)
      setStatus(`probe: ${viaBuffer.width()}x${viaBuffer.height()} — blue square should be visible`)
    } catch (error) {
      setStatus(`probe failed: ${String(error).slice(0, 140)}`)
    }
  }, [])

  /**
   * The control for {@link probe}.
   *
   * Draws the snapshot **directly**, with no native-buffer round trip, through
   * the identical Canvas and props. Without this, "the buffer image does not
   * draw" is indistinguishable from "this screen does not draw images", and
   * declaring a native limitation on that basis would be wrong.
   */
  const probeDirect = useCallback(() => {
    try {
      const surface = Skia.Surface.MakeOffscreen(64, 64)!
      const paint = Skia.Paint()
      paint.setColor(Skia.Color('#ff9933'))
      surface.getCanvas().drawRect({ x: 0, y: 0, width: 64, height: 64 }, paint)
      surface.flush()
      setProbeImage(surface.makeImageSnapshot())
      setStatus('control: orange square should be visible (no buffer round trip)')
    } catch (error) {
      setStatus(`control failed: ${String(error).slice(0, 140)}`)
    }
  }, [])

  /**
   * A CPU raster image, built from raw pixels.
   *
   * The third leg of the isolation. `<Rect>` draws, so the Canvas composites.
   * Both earlier image probes came from `Skia.Surface.MakeOffscreen`, so their
   * failure is equally consistent with "`<Image>` is broken here" and "images
   * from another GPU context do not draw". This one is neither GPU-backed nor
   * buffer-backed: if it draws, `<Image>` is fine and the problem is confined
   * to GPU/hardware-buffer images.
   */
  const probeRaster = useCallback(() => {
    try {
      const w = 2
      const h = 2
      const px = new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 0, 255,
      ])
      const data = Skia.Data.fromBytes(px)
      const image = Skia.Image.MakeImage(
        { width: w, height: h, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque },
        data,
        w * 4,
      )
      if (!image) {
        setStatus('raster: MakeImage returned null')
        return
      }
      setProbeImage(image)
      setStatus('raster: four colour quadrants should be visible (CPU image)')
    } catch (error) {
      setStatus(`raster failed: ${String(error).slice(0, 140)}`)
    }
  }, [])

  /**
   * Step 1 of M2C: prove a native `jsi::HostObject` reaches the UI runtime.
   *
   * Installs it on the React runtime, calls it there, then captures it in a
   * worklet and calls it again on the next display frame. Two things are being
   * established: that the call is *safe* in the pinned Worklets runtime, and
   * that both runtimes reach the **same** C++ object — proved by a shared
   * counter rather than assumed from the type.
   */
  const uiBinding = useCallback(() => {
    try {
      const installed = installNativeBinding()
      if (!installed) {
        setStatus('JSI install failed: no runtime pointer')
        return
      }
      const probe = (globalThis as Record<string, unknown>).__pictorVideoProbe as
        | { probe(): string; counter(): number }
        | undefined
      if (!probe) {
        setStatus('JSI installed but __pictorVideoProbe is not on the JS runtime')
        return
      }
      const jsWhere = probe.probe()
      const jsCount = probe.counter()
      bindingResult.value = ''
      runOnUI(() => {
        'worklet'
        try {
          const where = probe.probe()
          const count = probe.counter()
          bindingResult.value = `UI ${where} n=${count}`
        } catch (error) {
          bindingResult.value = `UI call failed: ${String(error)}`
        }
      })()
      setTimeout(() => {
        setStatus(`JS ${jsWhere} n=${jsCount} · ${bindingResult.value || 'UI pending'}`)
      }, 600)
    } catch (error) {
      setStatus(`JSI probe failed: ${String(error).slice(0, 150)}`)
    }
  }, [])

  const cycle = useCallback(() => {
    try {
      for (let i = 0; i < 20; i++) {
        const p = AndroidVideoPlayer.prepare(SOURCE)
        p.play()
        p.tick()
        p.seek(2 * SEC)
        p.tick()
        p.release()
      }
      setStatus('20 create/release cycles completed')
    } catch (error) {
      setStatus(`cycle failed: ${String(error).slice(0, 150)}`)
    }
  }, [])

  const live = () => {
    const p = player.current
    if (!p) return
    const t = p.tick()
    setReadout((prev) => ({
      ...prev,
      positionUs: t.positionUs,
      driftUs: t.driftUs,
      shownPtsUs: t.frame?.ptsUs ?? 0,
      hasFrame: t.frame !== null,
    }))
  }

  const ms = (us: number) => (us / 1000).toFixed(1)

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Video Playback Lab</Text>
      <Text style={styles.note}>{info || 'not prepared'}</Text>

      <View style={styles.stage}>
        <Canvas style={styles.canvas}>
          {/*
            Liveness marker. If this green corner is absent, the Canvas itself
            is not compositing and no image test below it means anything — which
            is exactly the trap that nearly produced a false "native limitation"
            verdict from two failing image probes.
          */}
          <Rect x={4} y={4} width={24} height={24} color="#2ecc71" />
          <SkiaImage
            image={probeImage ?? currentFrame}
            x={0}
            y={0}
            width={STAGE.width}
            height={STAGE.height}
            fit="contain"
          />
        </Canvas>
      </View>

      <View style={styles.buttons}>
        <Btn label="prepare" onPress={() => prepare(SOURCE)} />
        <Btn label="5min" onPress={() => prepare(SOURCE_LONG)} />
        <Btn label="play" onPress={act('playing', () => player.current?.play())} />
        <Btn label="pause" onPress={act('paused', () => player.current?.pause())} />
        <Btn label="release" onPress={act('released', teardown)} />
        <Btn label="sample" onPress={act('sampled', live)} />
        <Btn label="probe" onPress={probe} />
        <Btn label="JSI" onPress={uiBinding} />
        <Btn label="control" onPress={probeDirect} />
        <Btn label="raster" onPress={probeRaster} />
      </View>
      <View style={styles.buttons}>
        <Btn label="−1s" onPress={act('seek back', () => player.current?.seek(Math.max(0, readout.positionUs - SEC)))} />
        <Btn label="+1s" onPress={act('seek fwd', () => player.current?.seek(readout.positionUs + SEC))} />
        <Btn label="0s" onPress={act('seek 0', () => player.current?.seek(0))} />
        <Btn label="5s" onPress={act('seek 5s', () => player.current?.seek(5 * SEC))} />
        <Btn label="8s" onPress={act('seek 8s', () => player.current?.seek(8 * SEC))} />
      </View>
      <View style={styles.buttons}>
        {[1, 2, 3, 4, 5, 6].map((n) => (
          <Btn
            key={n}
            label={`S${n}`}
            onPress={act(`stage ${n}`, () => {
              stage.current = n
              displayStage.value = n
              player.current?.setStage(n)
              if (n === 6) player.current?.pause()
            })}
          />
        ))}
      </View>
      <View style={styles.buttons}>
        <Btn label="1x" onPress={act('rate 1', () => player.current?.setRate(1))} />
        <Btn label="0.5x" onPress={act('rate 0.5', () => player.current?.setRate(0.5))} />
        <Btn label="2x" onPress={act('rate 2', () => player.current?.setRate(2))} />
        <Btn label="20 cycles" onPress={cycle} />
        <Btn label="reset" onPress={act('reset', () => { driftMax.current = 0; outstandingMax.current = 0 })} />
      </View>

      <Text style={styles.status}>{status}</Text>

      <Row label="position" value={`${(readout.positionUs / SEC).toFixed(3)}s`} />
      <Row label="frame pts" value={readout.hasFrame ? `${(readout.shownPtsUs / SEC).toFixed(3)}s` : 'no frame'} />
      <Row label="drift now" value={`${ms(readout.driftUs)} ms`} />
      <Row
        label="steady p50/p95/max"
        value={
          readout.drift
            ? `${ms(readout.drift.p50Us)}/${ms(readout.drift.p95Us)}/${ms(readout.drift.maxUs)} ms · n=${readout.drift.samples} · ${readout.drift.withinOneFrame ? 'WITHIN 1 FRAME' : 'OVER'}`
            : '—'
        }
      />
      <Row
        label="transient max / recovery"
        value={
          readout.drift
            ? `${ms(readout.drift.transientMaxUs)} ms / ${ms(readout.drift.worstRecoveryUs)} ms · n=${readout.drift.transientCount}`
            : '—'
        }
      />
      <Row label="last seek" value={readout.seek} />
      <Row label="decoupling" value={readout.decouple} />
      <Row
        label="offset p50/p95/p99/max"
        value={
          readout.sync
            ? `${ms(readout.sync.presentedOffset.p50)}/${ms(readout.sync.presentedOffset.p95)}/${ms(readout.sync.presentedOffset.p99)}/${ms(readout.sync.presentedOffset.max)} ms`
            : '—'
        }
      />
      <Row
        label="cause"
        value={
          readout.sync
            ? `${readout.sync.dominant} · decoder-late ${readout.sync.decoderLateTicks}/${readout.sync.ticks} · sched-late ${readout.sync.schedulerLateTicks}/${readout.sync.ticks}`
            : '—'
        }
      />
      <Row
        label="decoder-late p50/p95"
        value={readout.sync ? `${ms(readout.sync.decoderLate.p50)}/${ms(readout.sync.decoderLate.p95)} ms` : '—'}
      />
      <Row
        label="sched-late p50/p95"
        value={readout.sync ? `${ms(readout.sync.schedulerLate.p50)}/${ms(readout.sync.schedulerLate.p95)} ms` : '—'}
      />
      <Row
        label="quantisation p95 / correction p95"
        value={readout.sync ? `${ms(readout.sync.quantisation.p95)} / ${ms(readout.sync.correction.p95)} ms` : '—'}
      />
      <Row
        label="tick interval p50/p95/max"
        value={
          readout.sync
            ? `${ms(readout.sync.tickInterval.p50)}/${ms(readout.sync.tickInterval.p95)}/${ms(readout.sync.tickInterval.max)} ms`
            : '—'
        }
      />
      <Row label="decode p50/p90/p95/p99" value={`${ms(readout.p50)}/${ms(readout.p90)}/${ms(readout.p95)}/${ms(readout.p99)} ms`} />
      <Row label="ticks" value={`${readout.ticks}`} />
      <Row label="decoded (native)" value={`${readout.decoded}`} />
      <Row label="acquired / presented" value={`${readout.acquired} / ${readout.presented}`} />
      <Row label="dropped / retired" value={`${readout.dropped} / ${readout.retired}`} />
      <Row
        label="decoder sees / fed to"
        value={`${(readout.decoderPositionUs / SEC).toFixed(3)}s / ${(readout.lastQueuedPtsUs / SEC).toFixed(3)}s · paced ${readout.paced} · pts ${readout.ptsSource}`}
      />
      <Row
        label="images acq/closed"
        value={`${readout.imagesAcquired} / ${readout.imagesClosed}${readout.imagesAcquired === readout.imagesClosed + readout.heldCount ? ' OK' : ' MISMATCH'}`}
      />
      <Row
        label="buffers acq/released"
        value={`${readout.buffersAcquired} / ${readout.buffersReleased}${readout.buffersAcquired === readout.buffersReleased + readout.heldCount ? ' OK' : ' MISMATCH'}`}
      />
      <Row label="SkImages made/disposed" value={`${readout.skCreated} / ${readout.skDisposed}`} />
      <Row label="held / output released" value={`${readout.heldCount} / ${readout.outputBuffersReleased}`} />
      <Row label="native heap" value={`${(readout.nativeHeapBytes / (1024 * 1024)).toFixed(0)} MB · stage ${stage.current}`} />
      <Row label="outstanding" value={`${readout.outstanding} (max ${readout.outstandingMax})`} />
      <Row
        label="ownership balances"
        value={
          readout.acquired === 0
            ? '—'
            : `${readout.retired + readout.dropped + readout.outstanding} vs ${readout.acquired} ${readout.retired + readout.dropped + readout.outstanding === readout.acquired ? 'OK' : 'MISMATCH'}`
        }
      />
    </ScrollView>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  )
}

function Btn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 12, paddingTop: 84, paddingBottom: 40 },
  h1: { color: '#fff', fontSize: 19, fontWeight: '700' },
  note: { color: '#888', fontSize: 11, marginTop: 2, marginBottom: 8 },
  stage: { alignItems: 'center', marginBottom: 8 },
  canvas: { width: STAGE.width, height: STAGE.height, backgroundColor: '#111' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 5 },
  button: { backgroundColor: '#1e1e1e', borderRadius: 6, paddingVertical: 6, paddingHorizontal: 9 },
  buttonText: { color: '#fff', fontSize: 11 },
  status: { color: '#7c7', fontSize: 11, marginVertical: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  rowLabel: { color: '#aaa', fontSize: 11 },
  rowValue: { color: '#fff', fontSize: 11, fontVariant: ['tabular-nums'] },
})
