/**
 * One-clip Media3 proof.
 *
 * ExoPlayer decodes into the persistent `SurfaceTexture`; the UI runtime pulls
 * each frame into one external texture and one `SkImage`; Skia composes. This
 * screen sends controls and reads a throttled snapshot — that is all the JS
 * involvement there is, and none of it is per frame.
 *
 * The transform and texture description come from `useExternalTexture` in
 * `@pictor-sdk/video-skia`. They are deliberately *not* reimplemented here: a
 * worklet-marked helper imported across a package boundary is not linked at the
 * call site, and the answer to that is a hook whose worklet is compiled inside
 * the package, not a copy of its arithmetic.
 */
import {
  AndroidVideoPlayer,
  beginPhase,
  createMemoryGuard,
  describeTrip,
  observeMemory,
  distribution,
  Media3,
  observe,
  type Media3State,
  type Phase,
  type PhaseState,
} from '@pictor-sdk/video-android'
import { useExternalTexture, type ExternalTextureSurface } from '@pictor-sdk/video-skia'
import { Canvas, Group, Image as SkiaImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { runOnUI, useSharedValue } from 'react-native-reanimated'

const SHORT = 'android.resource://dev.pictor.example/raw/clipa'
const LONG = 'android.resource://dev.pictor.example/raw/cliplong'
/** 1920x1080, to prove the transform handles a landscape source. */
const LANDSCAPE = 'android.resource://dev.pictor.example/raw/cliplandscape'
/**
 * Served from a controlled endpoint over `adb reverse`, so the remote path is
 * exercised without depending on the public internet — and so the server can be
 * stopped on purpose to see the error and reconnect behaviour.
 */
const REMOTE = 'http://127.0.0.1:8099/cliplandscape.mp4'
const SEC = 1_000_000
const STAGE = { width: 236, height: 420 }
/** The decoded size. The clip fixtures are portrait 1080×1920. */
const FRAME = { width: 1080, height: 1920 }
export function Media3Lab() {
  const [surface, setSurface] = useState<ExternalTextureSurface | undefined>(undefined)
  const [state, setState] = useState<Media3State | null>(null)
  const [status, setStatus] = useState('idle')
  const textureId = useSharedValue(0)

  // From the player once known, so a landscape source is not squeezed into a
  // portrait rectangle.
  const frameWidth = state?.width && state.width > 0 ? state.width : FRAME.width
  const frameHeight = state?.height && state.height > 0 ? state.height : FRAME.height

  // Letterbox inside the fixed stage rather than filling it. `fit="fill"` made
  // the 1920×1080 fixture read as a portrait picture: the pixels and the timing
  // were right and only the destination rectangle was wrong, which is exactly
  // the kind of thing a landscape gate exists to catch.
  const scale = Math.min(STAGE.width / frameWidth, STAGE.height / frameHeight)
  const fitWidth = Math.round(frameWidth * scale)
  const fitHeight = Math.round(frameHeight * scale)
  const fitX = Math.round((STAGE.width - fitWidth) / 2)
  const fitY = Math.round((STAGE.height - fitHeight) / 2)

  const { image, transform, timestampUs, frames, timings, writes, latest, generation } =
    useExternalTexture(surface, {
      width: frameWidth,
      height: frameHeight,
      displayWidth: fitWidth,
      displayHeight: fitHeight,
    })

  /**
   * Per-phase offsets, bucketed by convergence rather than by a timer.
   *
   * Every frame's offset comes from the sample paired with it, so nothing here
   * re-reads the player and nothing is sub-sampled. A transient owns its
   * samples until it converges; steady state never absorbs them.
   */
  const buckets = useRef<Record<string, number[]>>({})
  const scheduling = useRef<Record<string, number[]>>({})
  const delivery = useRef<Record<string, number[]>>({})
  const consumption = useRef<Record<string, number[]>>({})
  const anchorAge = useRef<Record<string, number[]>>({})
  const phase = useRef<PhaseState>(beginPhase('startup'))
  const drained = useRef(0)
  const recoveries = useRef<string[]>([])
  const [report, setReport] = useState('')

  /**
   * The safety cutoff, still here on purpose.
   *
   * A leak in this path once drove Android to reclaim across the device and
   * killed other applications. Attribution runs are exactly when that can
   * happen again, so the guard stays until M2 closes.
   */
  const guard = useRef(createMemoryGuard())
  const [tripped, setTripped] = useState('')
  /**
   * The same fact, where the guard can read it.
   *
   * `tripped` is state, for the label. The interval below closes over it once
   * and would therefore see `''` forever — the cutoff would fire on every tick
   * rather than once, releasing a player that was already released. A ref is
   * read at call time, which is what a guard needs.
   */
  const trippedRef = useRef('')

  /** One frame at 30 fps: what "converged" means here. */
  const BOUND_US = 33_333

  const enter = useCallback((next: Phase, label: string) => {
    phase.current = beginPhase(next)
    setStatus(label)
  }, [])

  /** Create the texture once, on the runtime whose GL context owns it. */
  const createSurface = useCallback(() => {
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setStatus('installVideoSurface failed')
      return
    }
    const published = (globalThis as unknown as { __pictorVideoSurface?: ExternalTextureSurface })
      .__pictorVideoSurface
    if (!published) {
      setStatus('__pictorVideoSurface missing')
      return
    }
    runOnUI(() => {
      'worklet'
      // Skia's context has to be current before the texture is made; a GPU
      // call on this thread is what puts it there.
      const created = (published as unknown as {
        create: (w: number, h: number) => { textureId: number; ok: boolean }
      }).create(FRAME.width, FRAME.height)
      textureId.value = created.textureId
    })()
    setSurface(published)
    setStatus('surface created')
  }, [textureId])

  const prepare = useCallback((uri: string) => {
    buckets.current = {}
    scheduling.current = {}
    delivery.current = {}
    consumption.current = {}
    anchorAge.current = {}
    drained.current = 0
    recoveries.current = []
    enter('source', Media3.prepare(uri) ? 'prepared' : `prepare failed: ${Media3.state().error}`)
  }, [enter])

  // Throttled, off the frame path, and the only consumer of the ring.
  useEffect(() => {
    const id = setInterval(() => {
      const snapshot = Media3.state()
      setState(snapshot)
      if (!snapshot.released) {
        guard.current = observeMemory(guard.current, snapshot.nativeHeapBytes)
        const trip = describeTrip(guard.current)
        if (trip && !trippedRef.current) {
          trippedRef.current = trip
          setTripped(trip)
          Media3.release()
        }
      }

      const written = writes.value
      const ring = timings.value
      const size = 512
      const from = Math.max(drained.current, written - size)
      for (let i = from; i < written; i++) {
        const sample = ring[i % size]
        if (!sample) continue
        // The display offset is what "in sync" means; the other three are
        // recorded so a bad one can be attributed rather than guessed at.
        const step = observe(phase.current, sample.displayUs, BOUND_US)
        phase.current = step.state
        ;(buckets.current[step.bucket] ??= []).push(sample.displayUs)
        ;(scheduling.current[step.bucket] ??= []).push(sample.schedulingUs)
        ;(delivery.current[step.bucket] ??= []).push(sample.deliveryUs)
        ;(consumption.current[step.bucket] ??= []).push(sample.consumptionUs)
        ;(anchorAge.current[step.bucket] ??= []).push(sample.anchorAgeUs)
        if (step.state.converged && step.state.recoverySamples > 0 && step.bucket !== 'steady') {
          recoveries.current.push(
            `${step.bucket}:${step.state.recoverySamples}f/${(step.state.worstUs / 1000).toFixed(0)}ms` +
              (step.state.timedOut ? '!' : ''),
          )
          phase.current = beginPhase('steady')
        }
      }
      drained.current = written

      const say = (name: string, values: number[] | undefined) => {
        if (!values?.length) return '-'
        const d = distribution(values)
        return `${(d.p50 / 1000).toFixed(1)}/${(d.p95 / 1000).toFixed(1)}/${(d.max / 1000).toFixed(1)}`
      }
      setReport(
        `steady n=${buckets.current.steady?.length ?? 0}` +
          `  display ${say('display', buckets.current.steady)}` +
          `  sched ${say('sched', scheduling.current.steady)}` +
          `  deliver ${say('deliver', delivery.current.steady)}` +
          `  consume ${say('consume', consumption.current.steady)}` +
          `  anchorAge ${say('age', anchorAge.current.steady)}`,
      )
    }, 250)
    return () => clearInterval(id)
  }, [timings, writes])

  useEffect(() => () => Media3.release(), [])

  const ms = (us: number) => (us / SEC).toFixed(3)

  /**
   * Ten sessions of one configuration, logged for an external collector.
   *
   * Named rather than numbered in the log so a run cannot be misattributed
   * afterwards, and every line carries liveness — frames pulled and position —
   * so a configuration that silently stopped decoding cannot pass as bounded.
   */
  const attribution = useCallback(
    async (config: string, sessions = 10) => {
      setStatus(`attribution: ${config}`)
      for (let i = 0; i < sessions; i++) {
        if (config === 'noSurface') {
          Media3.prepareNoSurface(SHORT)
        } else if (config === 'reusePlayer') {
          if (i === 0) Media3.prepare(SHORT)
          else Media3.rebind(SHORT)
        } else {
          Media3.prepare(SHORT)
        }
        if (config !== 'surfaceOnly') Media3.play()
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 2500))
        const live = Media3.state()
        console.log(
          `[ATTR] config=${config} session=${i + 1} threads=${live.threads}` +
            ` pos=${live.positionUs} frames=${frames.value} texture=${textureId.value}` +
            ` gen=${live.generation} unpaired=${live.unpaired} coalesced=${live.coalesced}`,
        )
        if (config === 'reusePlayer') Media3.stopKeepingPlayer()
        else Media3.release()
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 800))
      }
      setStatus(`attribution done: ${config}`)
    },
    [frames, textureId],
  )

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Media3 One-Clip Proof</Text>
      <View style={styles.stage}>
        {/*
          Opaque on purpose, and it is a correctness fix rather than a style
          choice. A transparent Skia canvas is backed by a TextureView, and
          RNSkia then calls updateTexImage on that TextureView's own
          SurfaceTexture on every rendered frame — from a thread where it is not
          attached. It throws, RNSkia catches and logs it, and the rate scales
          with our frame rate: 207 exceptions in 10 s of playback. Opaque takes
          the ANativeWindow directly and the call never happens.
        */}
        <Canvas style={styles.canvas} opaque>
          <Group transform={[{ translateX: fitX }, { translateY: fitY }]}>
            <Group transform={transform}>
              <SkiaImage
                image={image}
                x={0}
                y={0}
                width={fitWidth}
                height={fitHeight}
                fit="fill"
              />
            </Group>
          </Group>
        </Canvas>
      </View>

      <View style={styles.buttons}>
        <Btn label="surface" onPress={createSurface} />
        <Btn label="10s" onPress={() => prepare(SHORT)} />
        <Btn label="5min" onPress={() => prepare(LONG)} />
        <Btn label="land" onPress={() => prepare(LANDSCAPE)} />
        <Btn label="remote" onPress={() => prepare(REMOTE)} />
        <Btn label="play" onPress={() => { Media3.play(); enter('pauseResume', 'playing') }} />
        <Btn label="pause" onPress={() => { Media3.pause(); enter('pauseResume', 'paused') }} />
        <Btn label="retry" onPress={() => { Media3.retry(); enter('source', 'retrying') }} />
        <Btn label="release" onPress={() => Media3.release()} />
      </View>
      <View style={styles.buttons}>
        <Btn label="attr noSurface" onPress={() => void attribution('noSurface')} />
        <Btn label="attr surfaceOnly" onPress={() => void attribution('surfaceOnly')} />
        <Btn label="attr playback" onPress={() => void attribution('playback')} />
        <Btn label="attr reusePlayer" onPress={() => void attribution('reusePlayer')} />
      </View>
      <View style={styles.buttons}>
        <Btn label="seek 0" onPress={() => { Media3.seek(0); enter('seek', 'seek 0') }} />
        <Btn label="seek 5s" onPress={() => { Media3.seek(5 * SEC); enter('seek', 'seek 5s') }} />
        <Btn label="1x" onPress={() => { Media3.setRate(1); enter('rateChange', 'rate 1') }} />
        <Btn label="0.5x" onPress={() => { Media3.setRate(0.5); enter('rateChange', 'rate 0.5') }} />
        <Btn label="2x" onPress={() => { Media3.setRate(2); enter('rateChange', 'rate 2') }} />
      </View>

      <Text style={styles.status}>{status}</Text>
      {tripped ? <Text style={styles.status}>CUTOFF: {tripped}</Text> : null}
      <Row label="position" value={state ? `${ms(state.positionUs)}s` : '-'} />
      <Row label="duration" value={state ? `${ms(state.durationUs)}s` : '-'} />
      <Row
        label="playing / ready / buffering"
        value={state ? `${state.playing} / ${state.ready} / ${state.buffering}` : '-'}
      />
      <Row label="rate" value={state ? `${state.rate}` : '-'} />
      <Row label="video size" value={state ? `${state.width}x${state.height}` : '-'} />
      <Row
        label="source errors"
        value={
          // The count is cumulative and the rest describes the *live* error, so
          // a cleared one has to read as cleared. Showing "1 · fatal" after a
          // successful retry would report a recovery as a failure.
          !state || state.errorCount === 0
            ? 'none'
            : state.errorCode === 0
              ? `${state.errorCount} · cleared`
              : `${state.errorCount} · ${state.errorRecoverable ? 'recoverable' : 'fatal'} · ${state.errorMessage}`
        }
      />
      <Row label="frames pulled" value={`${frames.value}`} />
      <Row label="displayed pts" value={`${ms(timestampUs.value)}s`} />
      <Row
        label="latest sample (id · display)"
        value={
          latest.value
            ? `#${latest.value.sampleId} · ${(latest.value.displayUs / 1000).toFixed(1)} ms`
            : '-'
        }
      />
      <Row
        label="anchor changes / step / stale"
        value={
          state
            ? `${state.anchorChanges}/${state.anchorPublications} · ${(state.anchorMeanStepUs / 1000).toFixed(0)}ms mean, ${(state.anchorMaxStepUs / 1000).toFixed(0)}ms max · ${(state.anchorMaxStaleNs / 1e6).toFixed(0)}ms stale`
            : '-'
        }
      />
      <Row label="texture id" value={`${textureId.value}`} />
      <Row label="phases" value={report || '-'} />
      <Row label="recoveries" value={recoveries.current.join(' ') || '-'} />
      <Row
        label="unpaired / stale / overflow / hw"
        value={state ? `${state.unpaired} / ${state.stale} / ${state.overflowed} / ${state.queueHighWater} · coalesced ${state.coalesced}` : '-'}
      />
      <Row label="generation / queue" value={state ? `${state.generation} / ${state.queueDepth} · frame gen ${generation.value}` : '-'} />
      <Row label="error" value={state?.error || '—'} />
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
  content: { padding: 12, paddingTop: 70, paddingBottom: 40 },
  h1: { color: '#fff', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  stage: {
    width: STAGE.width,
    height: STAGE.height,
    backgroundColor: '#111',
    alignSelf: 'center',
    marginBottom: 8,
  },
  canvas: { width: STAGE.width, height: STAGE.height },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 5 },
  button: {
    backgroundColor: '#1e1e1e',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 9,
  },
  buttonText: { color: '#fff', fontSize: 11 },
  status: { color: '#7c7', fontSize: 11, marginVertical: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  rowLabel: { color: '#aaa', fontSize: 11 },
  rowValue: { color: '#fff', fontSize: 11, fontVariant: ['tabular-nums'] },
})
