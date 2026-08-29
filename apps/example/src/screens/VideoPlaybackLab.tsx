/**
 * Video Playback Lab — source selection, controls and diagnostics.
 *
 * **Nothing here runs per frame.** Selection, `SkImage` creation and frame
 * release all happen inside one worklet on the UI runtime, driven by
 * `useVideoFrame` from `@pictor/video-skia`. This screen calls play, pause,
 * seek and rate, and samples counters at 4 Hz — that is the whole of its
 * involvement in playback.
 *
 * Earlier revisions drove the frame path from `requestAnimationFrame` on the JS
 * thread and paid for it twice: `setState` per tick starved the thread and put
 * video 1.2 s behind audio, and acquisition waited for a JS tick, which the
 * sync decomposition could not tell apart from decoder lateness.
 */
import {
  AndroidVideoPlayer,
  createMemoryGuard,
  describeTrip,
  distribution,
  getVideoController,
  observeMemory,
  type MemoryGuard,
  type VideoController,
} from '@pictor/video-android'
import { useVideoFrame } from '@pictor/video-skia'
import { Canvas, Image as SkiaImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

const SHORT = 'android.resource://dev.pictor.example/raw/clipa'
const LONG = 'android.resource://dev.pictor.example/raw/cliplong'
const SEC = 1_000_000
const STAGE = { width: 236, height: 420 }

interface Readout {
  positionUs: number
  shownPtsUs: number
  decoded: number
  pushed: number
  evicted: number
  selectedCount: number
  retired: number
  flushed: number
  readyDepth: number
  visibleLatencyUs: number
  acquireLatencyUs: number
  outstanding: number
  heldCount: number
  imagesAcquired: number
  imagesClosed: number
  buffersAcquired: number
  buffersReleased: number
  nativeHeapBytes: number
  decodeP50: number
  decodeP95: number
  outputWhilePaced: number
  outputCallbacks: number
  lastError: string
  offsetN: number
  offsetP50: number
  offsetP95: number
  offsetP99: number
  offsetMax: number
  localTicks: number
  uiTicks: number
  uiError: string
}

const EMPTY: Readout = {
  positionUs: 0, shownPtsUs: 0, decoded: 0, pushed: 0, evicted: 0, selectedCount: 0,
  retired: 0, flushed: 0, readyDepth: 0, visibleLatencyUs: 0, acquireLatencyUs: 0,
  outstanding: 0, heldCount: 0, imagesAcquired: 0, imagesClosed: 0, buffersAcquired: 0,
  buffersReleased: 0, nativeHeapBytes: 0, decodeP50: 0, decodeP95: 0,
  outputWhilePaced: 0, outputCallbacks: 0, lastError: '', offsetN: 0, offsetP50: 0, offsetP95: 0, offsetP99: 0, offsetMax: 0, localTicks: 0, uiTicks: 0, uiError: '',
}

/**
 * The frame path, mounted only once a controller exists.
 *
 * `useVideoFrame` captures its controller in a worklet closure that is
 * registered once, so it has to be given a real one on its first render.
 * Mounting a child is how that is guaranteed; the alternative — parking the
 * controller in a shared value and reading it each tick — re-wraps the host
 * object into JS on every frame and leaks steadily.
 */
function VideoStage({
  controller,
  laneKey,
  noImage,
  ticks,
  error,
  onShutdown,
  onCached,
}: {
  controller: VideoController
  laneKey: string
  noImage: SharedValue<boolean>
  ticks: SharedValue<number>
  error: SharedValue<string>
  onShutdown: (fn: () => Promise<void>) => void
  onCached: (v: SharedValue<number>) => void
}) {
  const { image: frame, shutdown, cached } = useVideoFrame(
    controller,
    laneKey,
    true,
    noImage,
    ticks,
    error,
  )
  // Hand the coordinated teardown up, so the host awaits UI cleanup before it
  // releases the native session.
  useEffect(() => {
    onShutdown(shutdown)
    onCached(cached)
  }, [onShutdown, onCached, shutdown, cached])
  return (
    <Canvas style={styles.canvas}>
      <SkiaImage image={frame} x={0} y={0} width={STAGE.width} height={STAGE.height} fit="contain" />
    </Canvas>
  )
}

export function VideoPlaybackLab() {
  const player = useRef<AndroidVideoPlayer | null>(null)
  const guard = useRef<MemoryGuard>(createMemoryGuard())
  /**
   * Steady-state offset samples, at the 4 Hz diagnostic rate.
   *
   * Sampled, not per frame: nothing on the frame path may call into JS. The
   * offset is a slowly-varying quantity, so 4 Hz over ninety seconds is a fair
   * read of the steady state — it is not a per-frame census, and is not
   * reported as one.
   */
  const offsets = useRef<number[]>([])
  const [controller, setController] = useState<VideoController | undefined>(undefined)
  /** Which lane, and which incarnation of it, this session drew into. */
  const [laneKey, setLaneKey] = useState('0:0')
  const [readout, setReadout] = useState<Readout>(EMPTY)
  const [status, setStatus] = useState('idle')
  const [info, setInfo] = useState('')

  // Control: the same UI-runtime callback, declared in app code rather than in
  // a workspace package. If this counts and the library's does not, the
  // difference is the babel worklet transform, not Reanimated or the runtime.
  const localTicks = useSharedValue(0)
  useFrameCallback(() => {
    'worklet'
    localTicks.value += 1
  }, true)

  const noImage = useSharedValue(false)
  const [noImageOn, setNoImageOn] = useState(false)
  const uiTicks = useSharedValue(0)
  const uiError = useSharedValue('')

  const shutdownRef = useRef<(() => Promise<void>) | null>(null)
  const cachedRef = useRef<SharedValue<number> | null>(null)

  /**
   * Coordinated teardown: UI cleanup completes before the native session goes.
   *
   * Not React effect ordering — the stage unmounting and the player releasing
   * are siblings, and the disposal happens on another thread. Awaiting the
   * hook's own acknowledgement is the only ordering that holds.
   */
  /**
   * Step one only: UI cleanup, with the canvas still mounted.
   *
   * Separated from teardown so retention can be attributed. A canvas holding a
   * cleared image and a canvas that is gone are different states, and lumping
   * them together would hide which of the two is holding memory.
   */
  const uiStop = useCallback(async () => {
    const stop = shutdownRef.current
    shutdownRef.current = null
    if (stop) await stop()
  }, [])

  const teardown = useCallback(async () => {
    await uiStop()
    setController(undefined) // unmounts the canvas
    player.current?.release()
    player.current = null
    cachedRef.current = null
  }, [uiStop])

  useEffect(() => () => void teardown(), [teardown])

  const [pool, setPool] = useState(0)

  const prepare = useCallback(
    async (uri: string) => {
      try {
        await teardown()
        guard.current = createMemoryGuard()
        offsets.current = []
        const p = AndroidVideoPlayer.prepare(uri, pool > 0 ? { maxImages: pool } : undefined)
        player.current = p
        if (!p.installController()) {
          setStatus('controller install failed — no runtime pointer')
          return
        }
        const c = getVideoController()
        if (!c) {
          setStatus('installed but __pictorVideoController is missing')
          return
        }
        const st = p.stats()
        setLaneKey(`${st.laneId}:${st.laneGeneration}`)
        setController(c)
        setInfo(
          `${p.info.width}x${p.info.height} @${p.info.fps}fps · ${(p.info.durationUs / SEC).toFixed(2)}s · audio ${p.info.hasAudio ? `${p.info.sampleRate}Hz` : 'none'}`,
        )
        setStatus('prepared')
      } catch (error) {
        setStatus(`prepare failed: ${String(error).slice(0, 160)}`)
      }
    },
    [teardown, pool],
  )

  // Diagnostics only, at 4 Hz, deliberately off the frame path.
  useEffect(() => {
    const id = setInterval(() => {
      const p = player.current
      const c = getVideoController()
      if (!p || !c) return
      const s = p.stats()
      const n = c.counters()
      const off = c.selectedPtsUs() - c.mediaTimeUs()
      // Only once the pipeline is actually presenting: the startup ramp is not
      // steady state and must not be averaged into it.
      if (n.selected > 0 && s.decoded > 0) offsets.current.push(off)
      const dist = distribution(offsets.current)
      guard.current = observeMemory(guard.current, s.nativeHeapBytes)
      const trip = describeTrip(guard.current)
      if (trip) {
        void teardown()
        setStatus(`STOPPED: ${trip}`)
        return
      }
      console.log(
        `[SOAK] lane=${s.laneId}:${s.laneGeneration} lanes=${s.lanesBusy}/${s.lanesOpen}` +
          ` pool=${s.poolSize} peakHeld=${s.peakHeld} ready=${n.readyDepth}` +
          ` evicted=${n.evicted} flushed=${n.flushedByGeneration} p95=${Math.round(dist.p95 / 1000)}` +
          ` heapKb=${Math.round(s.nativeHeapBytes / 1024)} decoded=${s.decoded}` +
          ` ticks=${uiTicks.value} cached=${cachedRef.current?.value ?? 0}` +
          ` held=${s.heldCount} imgA=${s.imagesAcquired} imgC=${s.imagesClosed}` +
          ` bufA=${s.buffersAcquired} bufC=${s.buffersReleased} pos=${c.mediaTimeUs()}`,
      )
      setReadout({
        positionUs: c.mediaTimeUs(),
        shownPtsUs: c.selectedPtsUs(),
        decoded: s.decoded,
        pushed: n.pushed,
        evicted: n.evicted,
        selectedCount: n.selected,
        retired: n.retired,
        flushed: n.flushedByGeneration,
        readyDepth: n.readyDepth,
        visibleLatencyUs: n.visibleLatencyUs,
        acquireLatencyUs: s.acquireLatencyUs,
        outstanding: s.outstanding,
        heldCount: s.heldCount,
        imagesAcquired: s.imagesAcquired,
        imagesClosed: s.imagesClosed,
        buffersAcquired: s.buffersAcquired,
        buffersReleased: s.buffersReleased,
        nativeHeapBytes: s.nativeHeapBytes,
        decodeP50: s.decodeP50Us,
        decodeP95: s.decodeP95Us,
        outputWhilePaced: s.outputWhilePaced,
        outputCallbacks: s.outputCallbacks,
        lastError: s.lastError,
        offsetN: dist.n,
        offsetP50: dist.p50,
        offsetP95: dist.p95,
        offsetP99: dist.p99,
        offsetMax: dist.max,
        localTicks: localTicks.value,
        uiTicks: uiTicks.value,
        uiError: uiError.value,
      })
    }, 250)
    return () => clearInterval(id)
  }, [teardown, localTicks, uiTicks, uiError])

  const act = (label: string, fn: () => void) => () => {
    try {
      fn()
      setStatus(label)
    } catch (error) {
      setStatus(`${label} failed: ${String(error).slice(0, 140)}`)
    }
  }

  /** Twenty create/play/release cycles. */
  const cyclePlay = useCallback(() => {
    try {
      for (let i = 0; i < 20; i++) {
        const p = AndroidVideoPlayer.prepare(SHORT)
        p.play()
        p.release()
      }
      setStatus('20 create/play/release cycles completed')
    } catch (error) {
      setStatus(`play cycles failed: ${String(error).slice(0, 140)}`)
    }
  }, [])

  /** Twenty create/seek/release cycles, never playing. */
  const cycleSeek = useCallback(() => {
    try {
      for (let i = 0; i < 20; i++) {
        const p = AndroidVideoPlayer.prepare(SHORT)
        p.seek(i % 2 === 0 ? 0 : 3 * SEC)
        p.release()
      }
      setStatus('20 create/seek/release cycles completed')
    } catch (error) {
      setStatus(`seek cycles failed: ${String(error).slice(0, 140)}`)
    }
  }, [])

  const ms = (us: number) => (us / 1000).toFixed(1)
  const offsetUs = readout.shownPtsUs - readout.positionUs
  const ledgerOk =
    readout.imagesAcquired === readout.imagesClosed + readout.heldCount &&
    readout.buffersAcquired === readout.buffersReleased + readout.heldCount

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Video Playback Lab</Text>
      <Text style={styles.note}>{info || 'not prepared'}</Text>

      <View style={styles.stage}>
        {controller ? (
          <VideoStage
            controller={controller}
            laneKey={laneKey}
            noImage={noImage}
            ticks={uiTicks}
            error={uiError}
            onShutdown={(fn) => {
              shutdownRef.current = fn
            }}
            onCached={(v) => {
              cachedRef.current = v
            }}
          />
        ) : null}
      </View>

      <View style={styles.buttons}>
        <Btn label="10s" onPress={() => prepare(SHORT)} />
        <Btn label="5min" onPress={() => prepare(LONG)} />
        <Btn label="play" onPress={act('playing', () => player.current?.play())} />
        <Btn label="pause" onPress={act('paused', () => player.current?.pause())} />
        <Btn label="ui stop" onPress={act('ui stopped', uiStop)} />
        <Btn label="release" onPress={act('released', teardown)} />
      </View>
      <View style={styles.buttons}>
        <Btn label="0s" onPress={act('seek 0', () => player.current?.seek(0))} />
        <Btn label="1s" onPress={act('seek 1', () => player.current?.seek(SEC))} />
        <Btn label="5s" onPress={act('seek 5', () => player.current?.seek(5 * SEC))} />
        <Btn label="+1s" onPress={act('seek +1', () => player.current?.seek(readout.positionUs + SEC))} />
        <Btn label="−1s" onPress={act('seek −1', () => player.current?.seek(Math.max(0, readout.positionUs - SEC)))} />
      </View>
      <View style={styles.buttons}>
        <Btn label="1x" onPress={act('rate 1', () => player.current?.setRate(1))} />
        <Btn label="0.5x" onPress={act('rate 0.5', () => player.current?.setRate(0.5))} />
        <Btn label="2x" onPress={act('rate 2', () => player.current?.setRate(2))} />
        <Btn label="20 play" onPress={cyclePlay} />
        <Btn label="20 seek" onPress={cycleSeek} />
        {[0, 12, 14, 16, 24].map((n) => (
          <Btn
            key={n}
            label={n === 0 ? 'pool auto' : `pool ${n}`}
            active={pool === n}
            onPress={() => setPool(n)}
          />
        ))}
        <Btn
          label={noImageOn ? 'img OFF' : 'img ON'}
          onPress={() => {
            const next = !noImageOn
            setNoImageOn(next)
            noImage.value = next
            setStatus(next ? 'image creation disabled' : 'image creation enabled')
          }}
        />
      </View>

      <Text style={styles.status}>{status}</Text>

      <Row label="position" value={`${(readout.positionUs / SEC).toFixed(3)}s`} />
      <Row label="shown pts" value={`${(readout.shownPtsUs / SEC).toFixed(3)}s`} />
      <Row label="offset" value={`${ms(offsetUs)} ms`} />
      <Row
        label="offset p50/p95/p99/max"
        value={`${ms(readout.offsetP50)}/${ms(readout.offsetP95)}/${ms(readout.offsetP99)}/${ms(readout.offsetMax)} ms · n=${readout.offsetN}`}
      />
      <Row label="decode p50/p95" value={`${ms(readout.decodeP50)}/${ms(readout.decodeP95)} ms`} />
      <Row label="acquire latency" value={`${ms(readout.acquireLatencyUs)} ms`} />
      <Row label="acquire→visible" value={`${ms(readout.visibleLatencyUs)} ms`} />
      <Row label="ready depth" value={`${readout.readyDepth}`} />
      <Row label="UI callbacks lib/app" value={`${readout.uiTicks} / ${readout.localTicks}${readout.uiError ? ' · ' + readout.uiError : ''}`} />
      <Row label="decoded / pushed" value={`${readout.decoded} / ${readout.pushed}`} />
      <Row label="selected / retired" value={`${readout.selectedCount} / ${readout.retired}`} />
      <Row label="evicted / gen-flushed" value={`${readout.evicted} / ${readout.flushed}`} />
      <Row
        label="out-while-paced"
        value={`${readout.outputWhilePaced}/${readout.outputCallbacks}`}
      />
      <Row label="held / outstanding" value={`${readout.heldCount} / ${readout.outstanding}`} />
      <Row
        label="ownership"
        value={`img ${readout.imagesAcquired}/${readout.imagesClosed} · buf ${readout.buffersAcquired}/${readout.buffersReleased} ${ledgerOk ? 'OK' : 'MISMATCH'}`}
      />
      <Row label="native heap" value={`${(readout.nativeHeapBytes / (1024 * 1024)).toFixed(0)} MB`} />
      {readout.lastError ? <Row label="error" value={readout.lastError} /> : null}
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

function Btn({
  label,
  onPress,
  active,
}: {
  label: string
  onPress: () => void
  active?: boolean
}) {
  return (
    <Pressable onPress={onPress} style={[styles.button, active && styles.buttonActive]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 12, paddingTop: 84, paddingBottom: 40 },
  h1: { color: '#fff', fontSize: 19, fontWeight: '700' },
  note: { color: '#888', fontSize: 11, marginTop: 2, marginBottom: 8 },
  // Fixed height: the canvas only mounts once a controller exists, and a
  // container that collapses without it moves every control on the screen.
  stage: {
    alignItems: 'center',
    justifyContent: 'center',
    height: STAGE.height,
    backgroundColor: '#111',
    marginBottom: 8,
  },
  canvas: { width: STAGE.width, height: STAGE.height, backgroundColor: '#111' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 5 },
  buttonActive: { backgroundColor: '#2f5d8c' },
  button: { backgroundColor: '#1e1e1e', borderRadius: 6, paddingVertical: 6, paddingHorizontal: 9 },
  buttonText: { color: '#fff', fontSize: 11 },
  status: { color: '#7c7', fontSize: 11, marginVertical: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  rowLabel: { color: '#aaa', fontSize: 11 },
  rowValue: { color: '#fff', fontSize: 11, fontVariant: ['tabular-nums'] },
})
