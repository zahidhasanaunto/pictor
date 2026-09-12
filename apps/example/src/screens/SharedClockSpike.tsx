import { compileAudioMixProgram } from '@pictor-sdk/video-core'
import {
  AndroidVideoPlayer,
  compositionSpikeSpec,
  Media3,
  spikeClaim,
  preparePreviewMix,
  previewMixKey,
  resolveMixSources,
  spikePause,
  spikePlay,
  spikeDrain,
  spikeRelease,
  spikeSeek,
  spikeStart,
  spikeState,
  PREVIEW_OUTPUT_FPS,
  PREVIEW_TOLERANCE_US,
  checkCadence,
  classifyExcursions,
  scoreSubmissions,
  windowAround,
  type CompositionSpikeState,
  type CadenceClip,
  traceSeam,
  traceStartup,
  traceSubmission,
  type SpikeSample,
} from '@pictor-sdk/video-android'
import {
  RetentionLayer,
  runRetentionCycle,
  useExternalTexture,
  type ExternalTextureSurface,
  type RetentionLayerValue,
} from '@pictor-sdk/video-skia'
import { Canvas, Group, Image as SkiaImage, type SkImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import {
  runOnUI,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import {
  MARKER_CLIP,
  MARKER_TIMELINE_END_US,
  createMarkerIdentityProject,
} from '../media/markerIdentityFixture'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'
import {
  readSpikeLifecycle,
  writeSpikeLifecycle,
  type SpikeLifecycle,
} from '../media/musicProbeConfig'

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
  /** Whether this screen took the shared player away from the editor. */
  const seizedPlayer = useRef(false)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const [surface, setSurface] = useState<ExternalTextureSurface | undefined>(undefined)
  /*
    Which stack this process builds.

    Read once at mount and applied before anything is created: mixing the three
    in one process cannot say which owner accumulated graphics memory, which is
    the whole question.
  */
  const [lifecycle, setLifecycle] = useState<SpikeLifecycle>('ring')
  /*
    Two switches, both off by default.

    `markerProbe` reads each frame's band back out of the GPU, which stalls;
    `markerProject` swaps the three-clip acceptance document for one generated
    clip at 2x. They are separate because the probe is also worth running
    against the real document, and the clip is also worth playing without it.
  */
  const [markerProbe, setMarkerProbe] = useState(false)
  const [markerProject, setMarkerProject] = useState(false)
  /*
    The seam experiment, armed by hand and off by default.

    Pausing at the boundary alone deadlocks — twice measured, 2022 ms and 2007
    ms to the bound — because `CompositionPlayer` does not traverse an item
    boundary while paused. Seeking to the incoming item's own start is a
    different operation and is worth exactly one bounded test, so it is a switch
    rather than a default.
  */
  const seamSeekRef = useRef(false)
  const [seamSeek, setSeamSeek] = useState(false)
  /*
    Mirrored in a ref because the callbacks that read it do not depend on it.

    `start` and the cadence report are `useCallback`s with deliberately narrow
    dependency arrays — rebuilding them mid-run would drop the sampling they
    own. A first attempt at this toggle read the state through those closures
    and silently ran the three-clip document instead, reporting `clips: 3` for
    what was supposed to be one generated clip.
  */
  const markerProjectRef = useRef(false)
  useEffect(() => {
    let cancelled = false
    void readSpikeLifecycle().then((value) => {
      if (cancelled) return
      setLifecycle(value)
      say('SPIKELIFECYCLE', { configuration: value })
    })
    return () => {
      cancelled = true
    }
  }, [])
  const textureId = useSharedValue(0)

  /*
    The same live consumer the preview uses.

    An external OES texture, latched per frame and drawn by Skia. Nothing here
    is pre-rendered: the picture is whatever the decoder put into the texture a
    moment ago, which is what makes this a playback spike rather than a video
    player pointed at an exported file.
  */
  const {
    image,
    transform,
    retainedImage,
    ringLive,
    submissions,
    submissionWrites,
    ringOverflows,
    ringPeak,
    retainedBytes,
    retainedCopies,
    retainedCopyNs,
    retainedSkipped,
    retainedFailures,
    poolLive,
  } = useExternalTexture(surface, {
    width: FRAME.width,
    height: FRAME.height,
    displayWidth: STAGE.width,
    displayHeight: STAGE.height,
    // The spike's subject, and the third control's only difference.
    retainPresentation: lifecycle === 'ring',
    /*
      Identity from pixels, and it costs a GPU stall per frame.

      `readPixels` waits for the draw that produced the image, so a run with
      this on measures the probe rather than the path. Frame-time and
      synchronisation results are taken from runs with it off; identity results
      from runs with it on. Never both from one run.
    */
    markerProbe,
    // Only the generated fixture has content parity can be scored against.
    markerSourceFrames: markerProject ? MARKER_CLIP.frames : 0,
  })

  /*
    Composition consumes the retained image when there is one.

    Falling back to the external texture is the behaviour without retention, so
    a refused allocation degrades to the old picture rather than to no picture.
  */
  const presented = useDerivedValue(() => retainedImage.value ?? image.value)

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

  /**
   * Give the surface and the player back.
   *
   * The spike takes both so it can be the only producer. Returning them is what
   * lets the ordinary editor work again in the same process instead of finding
   * a released player it cannot rebuild — and it is the difference between a
   * harness and a trap.
   */
  const restoreOwnership = useCallback(() => {
    if (!seizedPlayer.current) return
    seizedPlayer.current = false
    // Re-installing publishes a fresh surface for whoever mounts next; the
    // editor's own effects prepare a player against it.
    const reinstalled = AndroidVideoPlayer.installVideoSurface()
    say('SPIKE', { stage: 'restore', reinstalled })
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

  /**
   * Localise every over-tolerance sample, with the evidence around it.
   *
   * Pulled from the retained ring rather than from what the sampler happened to
   * keep: the classifier needs the frame's own identity, both presentation
   * boundaries and the neighbouring samples, and none of that survives a
   * summary.
   */
  const localise = useCallback(() => {
    stopSampling()
    const rows: SpikeSample[] = []
    let from = 0
    let dropped = 0
    for (;;) {
      const page = spikeDrain(from, 400)
      dropped += page.dropped
      rows.push(...page.rows)
      if (!page.ok || page.rows.length === 0 || page.nextSeq === from) break
      from = page.nextSeq
    }
    const report = classifyExcursions(rows, { frameIntervalUs: 33_333 })

    /*
      Windows first, summary last, and the windows are capped.

      1328 excursions at sixteen rows apiece overran logcat's buffer and evicted
      the summary that was logged before them — the one line the gate actually
      reads. The cap is stated in the summary rather than applied quietly: a
      truncated dump that does not say so reads as a complete one.
    */
    const WINDOW_CAP = 12
    const shown = report.excursions.slice(0, WINDOW_CAP)
    for (const e of shown) {
      const around = windowAround(rows, e.seq, 250_000).map((x) => [
        x.seq,
        Math.round((x.atNs - rows[0]!.atNs) / 1_000_000),
        x.positionUs,
        x.framePtsUs,
        x.frameWindow,
        Math.round((x.frameConsumedNs - x.frameReleaseNs) / 1000),
        Math.round((x.atNs - x.frameConsumedNs) / 1000),
        x.epoch,
        x.coalesced,
        x.offered,
        x.taken,
      ])
      for (let i = 0; i < around.length; i += 16) {
        say('SPIKEWIN', { seq: e.seq, rows: around.slice(i, i + 16) })
      }
    }
    // Every excursion, compactly, so none is lost to the window cap.
    for (let i = 0; i < report.excursions.length; i += 24) {
      say(
        'SPIKEEXC',
        report.excursions
          .slice(i, i + 24)
          .map((e) => [e.seq, e.offsetUs, e.offsetAtIntendedUs, e.cause, e.sinceEpochMs, e.latchLagUs]),
      )
    }
    const state = spikeState()
    /*
      The gate is transport behaviour, so it is reported from the transport.

      "Preparing" is only meaningful if the audio actually stopped, and the
      evidence for that is the clock: a held interval is one where the position
      does not advance. Reported beside the hold's own duration so the two can
      be checked against each other.
    */
    const held = rows.filter((r) => !r.playing)
    const heldPositions = new Set(held.map((r) => r.positionUs))
    /*
      Scored where the picture is handed over, against the frame's valid span.

      The audio clock is interpolated to each submission instant from the same
      monotonic timeline the consumer stamps them on. Submission is not scanout:
      the compositor presents later, and that delay is common to every frame and
      is not measured here.
    */
    // The ring wraps, so a run longer than its capacity keeps the newest —
    // and the count says whether anything was lost.
    const written = submissionWrites.value
    const records = submissions.value.filter((r) => r !== null && r !== undefined)
    const submitted = scoreSubmissions(records, rows)
    /*
      The holds, reported on their own.

      A hold is a pause, not synchronisation, and it must not be folded into
      any sync figure. Listed individually because an average would make two
      150 ms stalls read like steady playback.
    */
    const holds = spikeState()
    say('SPIKEHOLD', {
      holdsMs: holds.seamHoldMs ?? [],
      timeouts: holds.seamHoldTimeouts ?? 0,
      active: holds.seamHoldActive ?? false,
    })
    /*
      Both clip boundaries, traced through the four stamps.

      The acquisition gap says delivery stopped; only the renderer's own
      metadata stamp says whether anything was produced to deliver. Run for the
      seams whether or not this run failed, so a passing run still shows the
      boundary's shape.
    */
    if (markerProjectRef.current) {
      /*
        The first frames, from both sides of the pairing.

        Media3's presentation time and the marker in the pixels are independent
        claims about the same frame. Joined, they separate "frames 2 to 6 were
        never produced" from "frame 7 arrived labelled as frame 2", which look
        the same in a cadence result and need opposite fixes.
      */
      const startup = traceStartup(rows, records, {
        sourceFps: MARKER_CLIP.fps,
        speed: MARKER_CLIP.speed,
        count: 10,
      })
      say('SPIKESTARTUP', {
        missing: startup.missingSourceFrames,
        misassociated: startup.misassociated,
        invalid: startup.invalid,
        reason: startup.reason,
        rows: startup.rows,
      })
    }
    for (const at of markerProjectRef.current ? [] : [10_000_000, 13_000_000]) {
      const seam = traceSeam(rows, at)
      say('SPIKESEAMTRACE', {
        atMs: at / 1000,
        owner: seam.owner,
        outputGapUs: seam.outputGapUs,
        acquireGapUs: seam.acquireGapUs,
        stageCount: seam.stages.length,
        invalid: seam.invalid,
        reason: seam.reason,
      })
      /*
        Stages in chunks, header first.

        A logcat payload is capped near 4 kB and the whole trace overran it,
        which drops the line rather than truncating the field — the summary went
        with it. @see SPIKEWIN, where this was learned the first time.
      */
      for (let i = 0; i < seam.stages.length; i += 10) {
        say('SPIKESEAMROWS', { atMs: at / 1000, from: i, rows: seam.stages.slice(i, i + 10) })
      }
    }
    /*
      The worst submission excursion, traced the same way as a wrong picture.

      Kept separate from the identity trace deliberately: one is a picture that
      was late against the audio clock and the other a picture that was the
      wrong frame, and merging their metrics would hide whichever is smaller.
    */
    if (submitted.excursions.length > 0) {
      const worstSubmission = [...submitted.excursions].sort((a, b) => b.errorUs - a.errorUs)[0]!
      const trace = traceSubmission(records, submitted.excursions, worstSubmission.frameId)
      say('SPIKETRACE', {
        kind: 'submission',
        errorUs: worstSubmission.errorUs,
        signedUs: worstSubmission.signedUs,
        spentOn: trace.spentOn,
        spentUs: trace.spentUs,
        invalid: trace.invalid,
        reason: trace.reason,
        rows: trace.rows,
      })
    }
    say('SPIKESUBMIT', {
      written,
      retainedRecords: records.length,
      scored: submitted.scored,
      unpaired: submitted.unpaired,
      worstErrorUs: submitted.worstErrorUs,
      excursions: submitted.excursions.length,
      // Three outcomes, not two: a score computed from nothing is not a pass.
      verdict: submitted.verdict,
      verdictReason: submitted.verdictReason,
      pass: submitted.pass,
      cadenceUs: submitted.cadenceUs,
      frameTimeUs: submitted.frameTimeUs,
      peakOccupancy: submitted.peakOccupancy,
      toleranceUs: submitted.toleranceUs,
    })
    for (let i = 0; i < submitted.excursions.length && i < 24; i += 1) {
      say('SPIKESUBEXC', submitted.excursions[i])
    }

    /*
      The seams, in full.

      Every excursion so far has landed at 10 s or 13 s, so the question is what
      the ring is doing across those windows rather than what it does on
      average. Submissions inside them are printed with their interval and
      occupancy, so a gap in the submitted sequence is visible as a gap rather
      than inferred from a worst case.
    */
    for (const seam of [10_000_000, 13_000_000]) {
      const near = records
        .filter((r) => Math.abs(r.ptsUs - seam) <= 400_000)
        .sort((a, b) => a.ptsUs - b.ptsUs)
        .map((r) => [r.frameId, r.ptsUs, r.intervalUs, r.occupancy, Math.round(r.submittedNs / 1000)])
      for (let i = 0; i < near.length; i += 14) {
        say('SPIKESEAM', { seam, rows: near.slice(i, i + 14) })
      }
    }

    /*
      Cadence per clip, and the frames that never arrived.

      The acceptance asks for expected against submitted unique frames: a clip
      of speed s holds each source frame for `sourceInterval / s` of project
      time, so its expected count over a span is the span divided by that.
    */
    /*
      The clips as the playlist compiled them, checked against the shared
      resampling rule at the preview's declared output rate — not against the
      source's frame count, which asked a 2x clip to run at 60 fps and then
      scored it for refusing.
    */
    const clips: CadenceClip[] = markerProjectRef.current
      ? [
          {
            name: 'marker 2x',
            timelineStartUs: 0,
            timelineEndUs: MARKER_TIMELINE_END_US,
            sourceStartUs: 0,
            sourceEndUs: MARKER_CLIP.durationUs,
            speed: MARKER_CLIP.speed,
            sourceFps: MARKER_CLIP.fps,
          },
        ]
      : [
      {
        name: 'clipa 1x',
        timelineStartUs: 0,
        timelineEndUs: 10_000_000,
        sourceStartUs: 0,
        sourceEndUs: 10_000_000,
        speed: 1,
        sourceFps: 30,
      },
      {
        name: 'clipb 2x',
        timelineStartUs: 10_000_000,
        timelineEndUs: 13_000_000,
        sourceStartUs: 0,
        sourceEndUs: 6_000_000,
        speed: 2,
        sourceFps: 30,
      },
      {
        name: 'prova 0.5x',
        timelineStartUs: 13_000_000,
        timelineEndUs: 33_000_000,
        sourceStartUs: 0,
        sourceEndUs: 10_000_000,
        speed: 0.5,
        sourceFps: 30,
      },
        ]
    const verdicts: string[] = []
    for (const clip of clips) {
      const cadence = checkCadence(clip, records, PREVIEW_OUTPUT_FPS, PREVIEW_TOLERANCE_US, rows)
      verdicts.push(cadence.verdict)
      const { wrong, ...summary } = cadence
      /*
        A sample of the wrong instants, not just their count.

        Twelve is enough to see whether they cluster or scatter, and small
        enough that a logcat buffer still holds the rest of the run.
      */
      /*
        The life of each wrong picture, not only the fact that it was wrong.

        Acquisition, due time, promotion and submission are four stamps on one
        frame; the largest gap between consecutive ones names the interval to
        investigate. Emitted for the worst offset in the clip rather than for
        all of them, because the question is where the time goes, and one
        complete window answers it where twelve partial ones do not.
      */
      const worst = [...wrong].sort(
        (a, b) => Math.abs(b.submittedMarker - b.expectedSourceFrame) -
          Math.abs(a.submittedMarker - a.expectedSourceFrame),
      )[0]
      if (worst !== undefined && worst.frameId >= 0) {
        const trace = traceSubmission(records, submitted.excursions, worst.frameId)
        say('SPIKETRACE', {
          kind: 'identity',
          clip: clip.name,
          expected: worst.expectedSourceFrame,
          shown: worst.submittedMarker,
          spentOn: trace.spentOn,
          spentUs: trace.spentUs,
          invalid: trace.invalid,
          reason: trace.reason,
          rows: trace.rows,
        })
      }
      say('SPIKEWRONG', {
        clip: clip.name,
        rows: wrong.slice(0, 12).map((w) => [
          Math.round(w.projectUs / 1000),
          w.expectedSourceFrame,
          w.submittedMarker,
          w.cause,
        ]),
      })
      say('SPIKECADENCE', {
        ...summary,
        wrongCount: wrong.length,
        // By cause, so the fix goes to the right place rather than to the seam
        // by default.
        byCause: wrong.reduce<Record<string, number>>((acc, w) => {
          acc[w.cause] = (acc[w.cause] ?? 0) + 1
          return acc
        }, {}),
        boundaryWrong: wrong.filter((w) => w.boundary).length,
      })
      // The evidence for each, capped and with the omission stated.
      for (let i = 0; i < wrong.length && i < 16; i += 1) say('SPIKEWRONG', wrong[i])
      if (wrong.length > 16) say('SPIKEWRONG', { omitted: wrong.length - 16 })
    }
    /*
      One verdict for the run, so the two halves cannot be read apart.

      A submission score passes on metadata alone, and a run with the probe off
      scores it happily while establishing nothing about which picture was
      shown. Invalid dominates: a run that did not measure identity did not
      measure acceptance, whatever its synchronisation figure says.
    */
    const worst = verdicts.includes('invalid')
      ? 'invalid'
      : verdicts.includes('fail') || submitted.verdict !== 'pass'
        ? 'fail'
        : 'pass'
    say('SPIKEACCEPT', {
      verdict: worst,
      clips: verdicts,
      submission: submitted.verdict,
      reason: submitted.verdictReason,
    })

    say('SPIKERETAIN', {
      configuration: lifecycle,
      // Allocation reported, never inferred: two RGBA8 surfaces at the project
      // resolution, or zero when Skia refused them.
      surfaceBytes: retainedBytes.value,
      liveSurfaces: ringLive.value.surfaces,
      liveImages: ringLive.value.images,
      overflows: ringOverflows.value,
      peakOccupancy: ringPeak.value,
      copies: retainedCopies.value,
      lastCopyUs: Math.round(retainedCopyNs.value / 1000),
      skippedBeforeDue: retainedSkipped.value,
      allocationFailures: retainedFailures.value,
    })
    say('SPIKEREADY', {
      intentPlaying: state.intentPlaying,
      releasePending: state.releasePending,
      releases: state.releases,
      readinessTimeouts: state.readinessTimeouts,
      readinessFailure: state.readinessFailure,
      lastHoldMs: state.holdMs,
      startupMs: state.startupMs,
      seekMs: state.seekMs,
      heldSamples: held.length,
      // One distinct position across the whole held interval is a clock that
      // really stopped; several is a clock that kept going while we called it
      // preparing.
      distinctPositionsWhileHeld: heldPositions.size,
    })
    say('SPIKELOCAL', {
      retained: rows.length,
      droppedFromRing: dropped,
      activeSamples: report.activeSamples,
      preparingSamples: report.preparingSamples,
      atLatch: {
        worstAbsUs: report.worstAbsUs,
        excursions: report.excursions.length,
        pass: report.pass,
      },
      atIntendedPresentation: {
        worstAbsUs: report.worstAtIntendedUs,
        over: report.overAtIntended,
        pass: report.passAtIntended,
      },
      meanLatchLagUs: report.meanLatchLagUs,
      byCause: report.byCause,
      // Reported apart, retained in acceptance: they are real playback, and if
      // the picture never catches up they are the only thing that says so.
      preRelease: {
        samples: report.preReleaseSamples,
        worstAbsUs: report.preReleaseWorstUs,
      },
      uncertainty: report.uncertainty,
      windowsShown: shown.length,
      windowsOmitted: report.excursions.length - shown.length,
    })
    setNote(`${report.excursions.length} excursions of ${report.activeSamples}`)
  }, [stopSampling])

  const start = useCallback(async () => {
    samples.current = []
    setNote('preparing…')
    const project = markerProjectRef.current
      ? createMarkerIdentityProject()
      : createMusicAcceptanceProject()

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

    const { spec, unsupported } = compositionSpikeSpec(
      project,
      // The compiled program's own end, which is what the mix was trimmed to.
      // Taking it from the compiler rather than from native keeps the duration
      // on the same side of the boundary as every other timing value.
      { uri: mix.uri, durationUs: Number(program.durationUs) },
      resolveSource,
    )
    const armed = seamSeekRef.current
      ? { ...spec, seamHold: true, seamSeek: true }
      : spec
    if (lifecycle === 'production') {
      /*
        Control 1: the production player on the production surface.

        Nothing is released and no composition is built — this is the baseline
        the other two are measured against, and it has to be the ordinary path
        rather than a version of it.
      */
      Media3.setPlaylist(
        {
          items: spec.items.map((item, index) => ({
            clipId: `spike-${index}`,
            source: { kind: 'uri', uri: item.uri },
            startUs: item.startUs,
            endUs: item.endUs,
            speed: item.speed,
            muted: true,
            timelineStartUs: 0,
            timelineEndUs: item.endUs - item.startUs,
          })) as never,
          unsupported: [],
        },
        { windowIndex: 0, positionUs: 0 },
      )
      say('SPIKE', { stage: 'start', ok: true, configuration: lifecycle })
      setNote('production stack')
      return
    }
    /*
      The other player gets the surface back first.

      One surface, one producer. Leaving the preview attached would have two
      players rendering into the same texture, and the picture would be
      whichever won — which is not a measurement of anything.

      Recorded, so `Release` can give ownership back rather than leaving the
      process with a surface nobody drives. Without that, returning to an
      editor in the same process found a released player and no way to rebuild
      it — measured, and the reason the first spike could only be used once per
      launch.
    */
    Media3.stopKeepingPlayer()
    Media3.release()
    seizedPlayer.current = true

    say('SPIKESPEC', {
      items: spec.items,
      mixUri: mix.uri.slice(-24),
      mixDurationUs: spec.mixDurationUs,
      unsupported,
    })
    const started = spikeStart(armed)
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

  /*
    Background stops, unmount releases.

    A composition holds a decoder, an audio sink and a video graph; leaving them
    running behind another app is the same defect the preview already fixed, and
    leaving them alive past unmount is how a spike becomes a leak that outlives
    the screen that made it.
  */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      /*
        Backgrounded, not merely inactive.

        Android reports a transient `inactive` while a launch settles, and
        pausing on it stopped the transport moments after it started — a whole
        run spent held, with the readiness gate correctly refusing to release
        something the host had just asked to pause.
      */
      if (status === 'background') {
        say('SPIKE', { stage: 'background', ...spikePause() })
      }
    })
    return () => {
      subscription.remove()
      say('SPIKE', { stage: 'unmount', ...spikeRelease() })
      restoreOwnership()
    }
  }, [restoreOwnership])

  /**
   * A -> B -> C, with the completions arriving out of order.
   *
   * Three requests are claimed in order, then attached in the order A, B, C
   * with delays chosen so an implementation that simply took the last caller
   * would also pass. What makes this a test is that A and B are attached
   * *after* C's id was claimed: only C may attach, and the other two must be
   * refused without ever building a player.
   */
  const raceABC = useCallback(async () => {
    // Always the acceptance document, whatever the identity toggle says: the
    // supersession gate is about three preparations racing, and a one-clip
    // fixture would quietly make it a weaker test than the one that passed.
    const project = createMusicAcceptanceProject()
    const program = compileAudioMixProgram(project)
    const resolved = resolveMixSources(project, program, (x) =>
      resolveSource(x as unknown as { kind: string; uri?: string }),
    )
    const programJson = JSON.stringify(program)
    const urisJson = JSON.stringify(resolved.uris)
    const mix = await preparePreviewMix('spike-race', programJson, urisJson)
    if (mix.ok === false) {
      setNote('race: mix failed')
      return
    }
    const base = compositionSpikeSpec(
      project,
      { uri: mix.uri, durationUs: Number(program.durationUs) },
      resolveSource,
    ).spec

    // Every id claimed before any attachment, which is what makes A and B
    // stale by the time they arrive.
    const ids = [spikeClaim(), spikeClaim(), spikeClaim()]
    const outcomes: Record<string, unknown>[] = []
    for (const [i, label] of ['A', 'B', 'C'].entries()) {
      await new Promise<void>((r) => setTimeout(() => r(), 300 * (3 - i)))
      const result = spikeStart({ ...base, requestId: ids[i] })
      outcomes.push({ label, requestId: ids[i], ...result })
    }
    const after = spikeState()
    say('SPIKERACE', {
      outcomes,
      attachedFor: ids[2],
      built: after.built,
      // Only C may have built anything.
      onlyCAttached:
        outcomes[0]?.superseded === true &&
        outcomes[1]?.superseded === true &&
        outcomes[2]?.ok === true,
    })
    setNote(`race: A=${outcomes[0]?.ok} B=${outcomes[1]?.ok} C=${outcomes[2]?.ok}`)
  }, [])

  /**
   * One retention cycle at one layer, on the GL context the ring uses.
   *
   * Driven a cycle at a time so graphics memory can be read between them after
   * the work has settled — and so a growing run can be stopped before it
   * reaches the multi-gigabyte crash the last experiment produced.
   */
  const retentionCycle = useCallback(
    (layer: RetentionLayerValue) => {
      runOnUI(
        (which: RetentionLayerValue, shown: SharedValue<SkImage | null>) => {
          'worklet'
          const result = runRetentionCycle(
            which,
            FRAME.width,
            FRAME.height,
            120,
            null,
            (img) => {
              // Layer 3's downstream: the same shared value composition reads,
              // so a retained picture has something real to retain.
              shown.value = img
            },
            // Pooled, so the comparison separates allocation from the work.
            true,
          )
          shown.value = null
          console.log('RETENTION ' + JSON.stringify(result))
        },
      )(layer, retainedImage)
      setNote(`retention layer ${layer}`)
    },
    [retainedImage],
  )

  const buttons: [string, () => void][] = [
    ['Surface', createSurface],
    // Each configuration needs its own fresh process, so these persist a
    // choice and the next launch applies it.
    ['Cfg:prod', () => void writeSpikeLifecycle('production')],
    ['Cfg:comp', () => void writeSpikeLifecycle('composition')],
    ['Cfg:ring', () => void writeSpikeLifecycle('ring')],
    // One clip at 2x whose frames name themselves: the isolated case the
    // identity trace points at.
    [
      'Proj:mkr',
      () =>
        setMarkerProject((on) => {
          markerProjectRef.current = !on
          return !on
        }),
    ],
    ['Start', () => void start()],
    ['Play', () => run('play', () => spikePlay(), 20_000)],
    ['Seek0', () => run('seek-back', () => spikeSeek(0), 6000)],
    ['Seek20', () => run('seek-fwd', () => spikeSeek(20_000_000), 6000)],
    ['Pause', () => run('pause', () => spikePause(), 2000)],
    ['L1', () => retentionCycle(RetentionLayer.SurfacesOnly)],
    ['L2', () => retentionCycle(RetentionLayer.Snapshots)],
    ['L3', () => retentionCycle(RetentionLayer.Published)],
    ['L4', () => retentionCycle(RetentionLayer.WrappedTexture)],
    /*
      What the pool is holding and what it has refused.

      The lease tests prove the bookkeeping; only a device can show whether the
      invalidation signal matches the real context lifecycle. This reads the
      counters from the runtime that owns them, after a background and return.
    */
    [
      'Pool',
      () => say('SPIKEPOOL', poolLive.value),
    ],
    /*
      The surface-retirement gate, in the three shapes that matter.

      `create` over a live surface, an ordinary `release`, and a
      `releaseGeneration` naming a generation that is not current. The first is
      the regression: it used to overwrite a live SurfaceTexture, its Surface,
      its GL texture and four JNI global refs without freeing any of them, one
      1080x1920 buffer per call. The third must do nothing at all — a late
      teardown naming an old generation would otherwise tear down its
      replacement.

      Run on the UI runtime, where the EGL context is, and asserted on `live`
      rather than on graphics memory, which settles on its own schedule.
    */
    [
      'Surf',
      () => {
        const published = (
          globalThis as unknown as { __pictorVideoSurface?: ExternalTextureSurface }
        ).__pictorVideoSurface
        if (!published) {
          setNote('no surface host object')
          return
        }
        runOnUI((host: ExternalTextureSurface) => {
          'worklet'
          const api = host as unknown as {
            create: (w: number, h: number) => { generation: number; ok: boolean }
            release: () => boolean
            releaseGeneration: (g: number) => boolean
            surfaceCounters: () => { creates: number; retires: number; live: number }
          }
          const steps: { step: string; live: number; retires: number; ok: boolean }[] = []
          const note = (step: string, ok: boolean) => {
            const c = api.surfaceCounters()
            steps.push({ step, live: c.live, retires: c.retires, ok })
          }

          api.release()
          note('clean', true)

          const first = api.create(FRAME.width, FRAME.height)
          note('create', first.ok)

          // Create over a live surface: the old one must be gone, not stranded.
          const second = api.create(FRAME.width, FRAME.height)
          note('create-over-live', second.ok && second.generation !== first.generation)

          // A stale generation names a surface that is already gone: no-op.
          const staleRefused = api.releaseGeneration(first.generation) === false
          note('stale-generation', staleRefused)

          note('release', api.release())

          console.log('SPIKESURF ' + JSON.stringify(steps))
        })(published)
        setNote('surface gate run')
      },
    ],
    [
      'Seam',
      () =>
        setSeamSeek((on) => {
          seamSeekRef.current = !on
          return !on
        }),
    ],
    ['Probe', () => setMarkerProbe((on) => !on)],
    ['Report', report],
    ['A>B>C', () => void raceABC()],
    ['Localise', localise],
    [
      'Release',
      () => {
        stopSampling()
        say('SPIKE', { stage: 'release', ...spikeRelease() })
        restoreOwnership()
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
              image={presented}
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
      {/*
        Which switches are armed, on screen.

        Both change what a run means — one swaps the document, the other adds a
        per-frame GPU stall — and a run whose configuration is only visible in
        the operator's memory is a run whose numbers cannot be trusted later.
      */}
      <Text style={styles.note}>
        {note}
        {markerProject ? ' · marker clip' : ''}
        {markerProbe ? ' · probe (stalls)' : ''}
        {seamSeek ? ' · seam seek (pauses)' : ''}
      </Text>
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
