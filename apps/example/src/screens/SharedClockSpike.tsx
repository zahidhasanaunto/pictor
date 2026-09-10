import { compileAudioMixProgram } from '@pictor/video-core'
import {
  AndroidVideoPlayer,
  compositionSpikeSpec,
  Media3,
  preparePreviewMix,
  previewMixKey,
  resolveMixSources,
  spikePause,
  spikePlay,
  spikeRelease,
  spikeSeek,
  spikeStart,
  spikeState,
  type CompositionSpikeState,
} from '@pictor/video-android'
import { useExternalTexture, type ExternalTextureSurface } from '@pictor/video-skia'
import { Canvas, Group, Image as SkiaImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import { runOnUI, useSharedValue } from 'react-native-reanimated'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'

/** The document's size. The acceptance fixture is portrait 1080x1920. */
const FRAME = { width: 1080, height: 1920 }
const STAGE = { width: 270, height: 480 }

/**
 * The shared-clock playback spike.
 *
 * ## What it is for
 *
 * One question: can a single playback-clock authority drive the picture and a
 * prepared, project-wide mix at once, well enough to hold 60 ms through
 * startup, both speed-changing seams and seeks?
 *
 * The two-player preview cannot. That is attributed rather than assumed —
 * anchors polled at 50 ms leave a single comparison uncertain by up to ±56 ms
 * against a 60 ms tolerance, the correction loop runs at 500 ms while each
 * corrective seek costs 200-400 ms, and at a seam the project clock divides by
 * a speed the player applies about 450 ms later.
 *
 * ## Why the measurement is different here
 *
 * The old instrument compared two polled anchors and could not decide a
 * near-threshold result. This reads the composition's own position and the
 * presented frame **in one call**, so the only uncertainty left is the
 * position's millisecond quantisation plus the frame's own age — and the age is
 * recorded per sample, so a reading taken while the picture was stalled is
 * excluded rather than averaged in.
 *
 * Readiness is reported apart from synchronisation. A preparation pause is a
 * latency figure; an offset while playback advances is an error. Averaging one
 * into the other is how a slow start reads as drift.
 *
 * ## Scope
 *
 * Diagnostics-only, and it changes nothing about preparation or export: it
 * plays the same prepared mix file the current preview plays. It claims nothing
 * about live PCM gain or fades, which are a separate capability.
 */

const say = (tag: string, value: unknown) => console.log(tag + ' ' + JSON.stringify(value))

/** Sources are bundled `android.resource://` URIs, so resolving is a read. */
function resolveSource(source: { kind: string; uri?: string }): string | null {
  return source.kind === 'uri' && source.uri ? source.uri : null
}

export function SharedClockSpike() {
  const [note, setNote] = useState('idle')
  const samples = useRef<(CompositionSpikeState & { phase: string })[]>([])
  const phase = useRef('idle')
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const [surface, setSurface] = useState<ExternalTextureSurface | undefined>(undefined)
  const textureId = useSharedValue(0)

  /*
    The same live consumer the preview uses.

    An external OES texture, latched per frame and drawn by Skia. Nothing here
    is pre-rendered: the picture is whatever the decoder put into the texture a
    moment ago, which is what makes this a playback spike rather than a video
    player pointed at an exported file.
  */
  const { image, transform } = useExternalTexture(surface, {
    width: FRAME.width,
    height: FRAME.height,
    displayWidth: STAGE.width,
    displayHeight: STAGE.height,
  })

  const createSurface = useCallback(() => {
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setNote('installVideoSurface failed')
      return
    }
    const published = (globalThis as unknown as { __pictorVideoSurface?: ExternalTextureSurface })
      .__pictorVideoSurface
    if (!published) {
      setNote('__pictorVideoSurface missing')
      return
    }
    runOnUI(() => {
      'worklet'
      // Skia's context must be current before the texture is made, and a GPU
      // call on this thread is what puts it there.
      const created = (
        published as unknown as {
          create: (w: number, h: number) => { textureId: number; ok: boolean }
        }
      ).create(FRAME.width, FRAME.height)
      textureId.value = created.textureId
    })()
    setSurface(published)
    setNote('surface created')
  }, [textureId])

  /*
    Background stops, unmount releases.

    A composition holds a decoder, an audio sink and a video graph; leaving them
    running behind another app is the same defect the preview already fixed, and
    leaving them alive past unmount is how a spike becomes a leak that outlives
    the screen that made it.
  */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status !== 'active') {
        say('SPIKE', { stage: 'background', ...spikePause() })
      }
    })
    return () => {
      subscription.remove()
      say('SPIKE', { stage: 'unmount', ...spikeRelease() })
    }
  }, [])

  /**
   * Sampling, off the frame path and off the JS render path.
   *
   * 20 ms because the reading is a single synchronous call that allocates one
   * object; the old 50 ms cadence existed because two anchors had to be polled
   * and the pump ran on the main looper.
   */
  const startSampling = useCallback(() => {
    if (timer.current) return
    timer.current = setInterval(() => {
      const s = spikeState()
      // The first reading is logged whatever it says: a sampler that silently
      // collects nothing and a pipeline that is genuinely idle look identical
      // in an empty array.
      if (samples.current.length === 0) say('SPIKEFIRST', s)
      if (s.attached) samples.current.push({ ...s, phase: phase.current })
    }, 20)
  }, [])

  const stopSampling = useCallback(() => {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
  }, [])

  const start = useCallback(async () => {
    samples.current = []
    setNote('preparing…')
    const project = createMusicAcceptanceProject()

    /*
      The mix, prepared exactly as the preview prepares it.

      Same compiler, same key, same file. A spike that prepared its own audio
      would be testing a different pipeline from the one being replaced.
    */
    const program = compileAudioMixProgram(project)
    const resolved = resolveMixSources(project, program, (s) =>
      resolveSource(s as unknown as { kind: string; uri?: string }),
    )
    const programJson = JSON.stringify(program)
    const urisJson = JSON.stringify(resolved.uris)
    const key = previewMixKey(programJson, urisJson)
    const mix = await preparePreviewMix(`spike-${key.slice(0, 8)}`, programJson, urisJson)
    if (mix.ok === false) {
      // Superseded and failed are different outcomes and the union says so;
      // a spike that reported both as "failed" would hide a race.
      const why = 'reason' in mix ? mix.reason : 'superseded'
      setNote(`mix failed: ${why}`)
      say('SPIKE', { stage: 'mix', ok: false, reason: why })
      return
    }

    /*
      The other player gets the surface back first.

      One surface, one producer. Leaving the preview attached would have two
      players rendering into the same texture, and the picture would be
      whichever won — which is not a measurement of anything.
    */
    Media3.stopKeepingPlayer()
    Media3.release()

    const { spec, unsupported } = compositionSpikeSpec(
      project,
      // The compiled program's own end, which is what the mix was trimmed to.
      // Taking it from the compiler rather than from native keeps the duration
      // on the same side of the boundary as every other timing value.
      { uri: mix.uri, durationUs: Number(program.durationUs) },
      resolveSource,
    )
    say('SPIKESPEC', {
      items: spec.items,
      mixUri: mix.uri.slice(-24),
      mixDurationUs: spec.mixDurationUs,
      unsupported,
    })
    const started = spikeStart(spec)
    say('SPIKE', { stage: 'start', ...started })
    setNote(started.ok === true ? 'started' : `start failed: ${String(started.error)}`)
  }, [])

  const run = useCallback(
    (label: string, action: () => void, forMs: number) => {
      say('SPIKEPHASE', { phase: label })
      phase.current = label
      action()
      startSampling()
      setTimeout(() => {
        const taken = samples.current.length
        setNote(`${label}: ${taken} samples`)
      }, forMs)
    },
    [startSampling],
  )

  const report = useCallback(() => {
    stopSampling()
    const rows = samples.current
    /*
      Only samples where the composition was actually advancing.

      A paused player's position does not move, so an offset computed from one
      is not a synchronisation error — including them is how a pause turns into
      a drift figure.
    */
    const advancing = rows.filter(
      (r) => r.playing === true && typeof r.presentedUs === 'number' && r.presentedUs >= 0,
    )
    /*
      A frame older than this is not a reading about synchronisation.

      The presented frame is whatever the consumer last latched, and during a
      stall that is a frame from seconds ago — comparing it against a clock
      that kept moving measures the stall, not the offset. Counted and reported
      separately rather than dropped silently.
    */
    const STALE_US = 100_000
    const fresh = advancing.filter((r) => Number(r.presentedAgeNs ?? 0) / 1000 <= STALE_US)
    const stale = advancing.length - fresh.length

    /*
      Both values brought to one instant.

      `positionUs` is the audio clock *now*; the presented frame was shown
      `presentedAgeNs` ago. Subtracting them directly charges the frame's own
      age to synchronisation, which is a measurement artefact and was worth
      about 170 ms. Rolling the position back to the moment that frame was
      presented is what puts them on the same monotonic instant — the rate is
      1x by construction here, so the roll-back is the age itself.
    */
    const offsets = fresh.map(
      (r) => Number(r.positionUs) - Number(r.presentedAgeNs ?? 0) / 1000 - Number(r.presentedUs),
    )
    const ages = fresh.map((r) => Number(r.presentedAgeNs ?? 0) / 1000)
    const worst = offsets.reduce((w, o) => Math.max(w, Math.abs(o)), 0)
    const over = offsets.filter((o) => Math.abs(o) > 60_000).length
    const playing = fresh

    const phases: Record<string, { n: number; worst: number; over: number }> = {}
    fresh.forEach((r, i) => {
      const bucket = (phases[r.phase] ??= { n: 0, worst: 0, over: 0 })
      bucket.n += 1
      bucket.worst = Math.max(bucket.worst, Math.abs(offsets[i]!))
      if (Math.abs(offsets[i]!) > 60_000) bucket.over += 1
    })
    say('SPIKERESULT', {
      samples: rows.length,
      // Stated before the verdict. A gate with no samples has not passed, and
      // `over === 0` would say it had.
      decidable: playing.length > 0,
      playingSamples: playing.length,
      // Uncertainty first: a verdict from an instrument whose error bar is
      // wider than the tolerance is not a verdict.
      uncertainty: {
        positionQuantumUs: 1000,
        presentedAgeUs: {
          min: Math.round(Math.min(...ages, 0)),
          max: Math.round(Math.max(...ages, 0)),
          mean: ages.length ? Math.round(ages.reduce((a, b) => a + b, 0) / ages.length) : 0,
        },
        // The pairing's own error: how long the paired read took, and how
        // stale the snapshot was when it was read out. The first bounds
        // whether the two values describe the same instant; the second only
        // affects freshness.
        readSpanUs: Math.round(
          Math.max(...playing.map((r) => Number(r.readSpanNs ?? 0) / 1000), 0),
        ),
        pairingAgeUs: Math.round(
          Math.max(...playing.map((r) => Number(r.pairingAgeNs ?? 0) / 1000), 0),
        ),
      },
      offsetUs: {
        min: Math.min(...offsets, 0),
        max: Math.max(...offsets, 0),
        worstAbs: worst,
        over60ms: over,
      },
      staleSamples: stale,
      byPhase: phases,
      readiness: { startupMs: rows[rows.length - 1]?.startupMs, seekMs: rows[rows.length - 1]?.seekMs },
      pass: playing.length > 0 && over === 0,
    })
    setNote(`worst=${(worst / 1000).toFixed(0)}ms over=${over}/${playing.length}`)
  }, [stopSampling])

  const buttons: [string, () => void][] = [
    ['Surface', createSurface],
    ['Start', () => void start()],
    ['Play', () => run('play', () => spikePlay(), 20_000)],
    ['Seek0', () => run('seek-back', () => spikeSeek(0), 6000)],
    ['Seek20', () => run('seek-fwd', () => spikeSeek(20_000_000), 6000)],
    ['Pause', () => run('pause', () => spikePause(), 2000)],
    ['Report', report],
    [
      'Release',
      () => {
        stopSampling()
        say('SPIKE', { stage: 'release', ...spikeRelease() })
        setNote('released')
      },
    ],
  ]

  return (
    <View style={styles.root}>
      <View style={styles.stage}>
        {/*
          Opaque: a transparent Skia canvas is backed by a TextureView, and
          RNSkia then calls updateTexImage on that view's own SurfaceTexture
          from a thread where it is not attached — hundreds of caught
          exceptions a second, scaling with the frame rate.
        */}
        <Canvas style={styles.canvas} opaque>
          <Group transform={transform}>
            <SkiaImage
              image={image}
              x={0}
              y={0}
              width={STAGE.width}
              height={STAGE.height}
              fit="fill"
            />
          </Group>
        </Canvas>
      </View>
      <View style={styles.strip}>
        {buttons.map(([label, fn]) => (
          <Pressable key={label} style={styles.button} onPress={fn} accessibilityLabel={label}>
            <Text style={styles.buttonText}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.note}>{note}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000', justifyContent: 'flex-end' },
  stage: {
    width: STAGE.width,
    height: STAGE.height,
    alignSelf: 'center',
    marginBottom: 12,
    backgroundColor: '#111113',
  },
  canvas: { flex: 1 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 8, backgroundColor: '#1c1c1e' },
  button: {
    backgroundColor: '#2c2c2e',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  buttonText: { color: '#f2f2f7', fontSize: 12 },
  note: { color: '#8ef58e', fontSize: 10, fontFamily: 'monospace', padding: 8 },
})
