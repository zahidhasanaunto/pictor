import {
  armPreviewTrace,
  drainAllPreviewTrace,
  markPreviewTrace,
  PHASE_MARK_PREFIX,
  PREVIEW_DRIFT_TOLERANCE_US,
  previewFramePipeline,
  previewParts,
  previewCodecLedger,
  previewMixLedger,
  previewSyncCounters,
  setPreviewParts,
  stopPreviewForHost,
  summariseOffsets,
  summarisePhases,
} from '@pictor-sdk/video-android'
import React, { useCallback, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

/**
 * The acceptance harness, kept rather than rebuilt.
 *
 * Every synchronisation number in the Music gates comes from the native paired
 * trace, and reaching it needs three controls: arm the sampler, label a case,
 * drain what was recorded. Reconstructing those by hand for each run is how a
 * measurement ends up subtly different from the one it is being compared
 * against — and two of the defects found here were in the *measurement* rather
 * than the product.
 *
 * So it lives in the repository, switched off. {@link MUSIC_TRACE} is flipped
 * by hand for a gate run and reverted before committing, and
 * `diagnosticsBoundary.test.ts` refuses to let it be committed on.
 *
 * That flag is convenience, not the boundary. It is a module constant, Metro
 * does not fold it away across modules, and this code is in the bundle whether
 * it is true or false. What actually stops a shipped build from recording
 * anything is native: every trace entry point returns
 * `Diagnostics.unavailable()` unless `BuildConfig.PICTOR_DIAGNOSTICS` was true
 * at compile time, so `armed` stays false and every `record` is a volatile read
 * and a return. `productionBoundary.test.ts` asserts that.
 */

/**
 * Whether the acceptance harness strip is shown.
 *
 * Off, and the shipped example is what this screen looks like with it off.
 */
export const MUSIC_TRACE = false

/** What the harness prints, tagged so a gate can find it in logcat. */
const say = (tag: string, value: unknown) => console.log(tag + ' ' + JSON.stringify(value))

export function MusicTraceStrip() {
  const [note, setNote] = useState('trace off')
  /*
    Marks are numbered, not named, because the strip has one button and a gate
    has many phases. The runner logs the name against the number, and the
    numbering is what lets a phase be identified without a keyboard on a device.
  */
  const phase = useRef(0)

  const arm = useCallback(() => {
    // 50 ms, matching the players' own anchors. 25 ms was measured starving the
    // renderer, and an instrument that changes what it measures is worse than
    // none.
    const ok = armPreviewTrace(true, 50)
    setNote(ok ? 'armed @50ms' : 'unavailable')
  }, [])

  /**
   * Frames drawn since the last press.
   *
   * The disruption check: read it before and after an identical playback
   * sequence, once with the trace off and once with it on. If the drawn count
   * advances at the same rate either way, the instrument is not changing the
   * thing it measures.
   */
  const frames = useCallback(() => {
    const p = previewFramePipeline()
    say('FRAMES', p)
    setNote(`offered=${p.offered} avail=${p.available} taken=${p.taken}`)
  }, [])

  /** Background, picker and unmount all reach the same override. */
  const hostStop = useCallback(() => {
    stopPreviewForHost('gate')
    say('HOSTSTOP', previewSyncCounters())
    setNote('host stop sent')
  }, [])

  /**
   * The controlled comparison for correction-seek interference.
   *
   * Toggled in-process rather than persisted: the excursion it answers happens
   * at every seam of every run, so both arms are reachable without a restart,
   * and a restart would change more than the one variable.
   */
  const correction = useCallback(() => {
    const now = previewParts()
    const next = !(now?.driftCorrection ?? true)
    setPreviewParts({ driftCorrection: next })
    say('DRIFTCORRECTION', { enabled: next })
    setNote(`correction ${next ? 'on' : 'OFF'}`)
  }, [])

  const drain = useCallback(() => {
    const page = drainAllPreviewTrace(150)
    const offsets = summariseOffsets(page.events)

    // Events first: holds, releases, realignments and transport transitions
    // are what attribute an excursion to a cause.
    const marks = page.events.filter((e) => e.type !== 'sample')
    // Five at a time, with their payloads: "why it fired" lives in the payload,
    // and ten per line was truncating it.
    for (let i = 0; i < marks.length; i += 5) say('TRACEEV', marks.slice(i, i + 5))

    /*
      Then a downsampled series, so the *shape* is visible.

      A summary of min, max and mean cannot distinguish a steady offset from a
      spike at one seam, and those need different fixes.
    */
    const playing = page.events.filter(
      (e) => e.type === 'sample' && e.v.videoPlaying === true && e.v.audioPlaying === true,
    )
    const series = playing
      .filter((_, i) => i % 6 === 0)
      .map((e) => [
        Math.round(Number(e.v.videoUs) / 1000),
        Math.round(Number(e.v.offsetUs) / 1000),
        Math.round(Number(e.v.pfGlobalUs ?? -1) / 1000),
        Number(e.v.videoWindow),
        e.v.pfFresh === true ? 1 : 0,
        Number(e.v.pfId ?? -1),
        Number(e.v.pfPtsUs ?? -1),
        Number(e.v.pfGen ?? -1),
      ])
    for (let i = 0; i < series.length; i += 25) say('TRACESERIES', series.slice(i, i + 25))

    /*
      Full resolution, for attributing one transition.

      The downsampled series above shows the *shape* of a run; a transition
      lasts a second and a half and every sixth sample throws most of it away.
      These are the fields a transition is attributed with, as arrays rather
      than objects so a whole run survives logcat: time, offset, both rates,
      both anchor ages, the audio epoch and readiness, the window, and whether
      the presented frame was fresh.
    */
    const attribution = page.events
      .filter((e) => e.type === 'sample' && e.v.audioUs !== null)
      .map((e) => [
        Math.round(Number(e.v.videoUs) / 1000),
        Math.round(Number(e.v.offsetUs) / 1000),
        Number(e.v.videoRate),
        Number(e.v.audioRate ?? -1),
        Number(e.v.windowSpeed ?? -1),
        Math.round(Number(e.v.videoRawUs) / 1000),
        Math.round(Number(e.v.videoAnchorAgeNs) / 1_000_000),
        Math.round(Number(e.v.audioAnchorAgeNs) / 1_000_000),
        Number(e.v.audioEpoch ?? -1),
        e.v.audioReady === true ? 1 : 0,
        e.v.audioPlaying === true ? 1 : 0,
        e.v.videoPlaying === true ? 1 : 0,
        Number(e.v.videoWindow),
        e.v.pfFresh === true ? 1 : 0,
        e.v.videoBuffering === true ? 1 : 0,
      ])
    for (let i = 0; i < attribution.length; i += 20) {
      say('TRACEATTR', attribution.slice(i, i + 20))
    }

    // The frame pipeline across the same interval: which stage stopped.
    const pipeline = page.events
      .filter((e) => e.type === 'sample')
      .filter((_, i) => i % 12 === 0)
      .map((e) => [
        Math.round(Number(e.v.videoUs) / 1000),
        Number(e.v.fcOffered),
        Number(e.v.fcAvailable),
        Number(e.v.fcTaken),
        Number(e.v.fcUnpaired),
        Number(e.v.fcOrphaned),
        Number(e.v.fcGeneration),
        Number(e.v.fcPtsUs ?? -1),
        Number(e.v.fcWindow ?? -1),
      ])
    for (let i = 0; i < pipeline.length; i += 18) say('TRACEPIPE', pipeline.slice(i, i + 18))

    /*
      The gate verdict, localised.

      Reported before the whole-run summary on purpose: a single worst-case
      number cannot distinguish a settling transient at a seam from a steady
      error, and reading the summary first is what led to three wrong
      attributions in this area.
    */
    /*
      Codecs, second players and preparation jobs — the three things a rebuild
      can leave behind that a file count would not show.

      Its own line, and without the per-codec entries: the full ledger runs past
      what a single logcat line survives, and a truncated line reads as a
      missing measurement rather than a long one.
    */
    const resources = previewCodecLedger()
    say('RESOURCES', {
      codecsLive: resources.live,
      codecsPeak: resources.peakLive,
      codecsTotal: resources.total,
      stuck: resources.entries.filter((e) => e.live === true || e.failure !== undefined).length,
      players: (resources as unknown as { players?: unknown }).players,
      jobs: (resources as unknown as { jobs?: unknown }).jobs,
    })

    say('TRACEPHASES', summarisePhases(page.events, PREVIEW_DRIFT_TOLERANCE_US))

    say('TRACESUM', {
      total: page.total,
      dropped: page.dropped,
      // First, because a summary from an invalid run is not a measurement.
      valid: page.valid,
      fault: page.fault,
      ...offsets,
      sync: previewSyncCounters(),
      ledger: previewMixLedger(),
    })
    setNote(
      `${page.valid ? 'valid' : 'INVALID'} n=${offsets.playingSamples} ` +
        `worst=${(offsets.worstAbsUs / 1000).toFixed(0)}ms ` +
        `fresh=${offsets.freshFrameSamples} stale=${offsets.staleFrameSamples} ` +
        `absent=${offsets.absentFrameSamples}/${offsets.samples}`,
    )
  }, [])

  return (
    <View style={styles.strip}>
      {(
        [
          ['Arm', arm],
          ['Frames', frames],
          [
            'Mark',
            () => {
              phase.current += 1
              markPreviewTrace(`${PHASE_MARK_PREFIX}${phase.current}`)
              setNote(`phase ${phase.current}`)
            },
          ],
          ['Corr', correction],
          ['Stop', hostStop],
          ['Drain', drain],
        ] as const
      ).map(([label, fn]) => (
        <Pressable key={label} style={styles.button} onPress={fn} accessibilityLabel={label}>
          <Text style={styles.buttonText}>{label}</Text>
        </Pressable>
      ))}
      <Text style={styles.note}>{note}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  strip: {
    position: 'absolute',
    left: 0,
    right: 0,
    /*
      Clear of the system gesture inset.

      At `bottom: 0` the controls sat about 37 px from the bottom of a 2400 px
      screen, inside the navigation gesture area. Tapping them triggered a
      system gesture instead — which brought the previously-used application to
      the foreground and looked exactly like an external interruption. Two runs
      were invalidated and blamed on the device before the pattern showed:
      Pictor held the foreground for 100 s untouched, and lost it only when the
      harness was tapped.
    */
    bottom: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: '#1c1c1e',
  },
  button: {
    backgroundColor: '#2c2c2e',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  buttonText: { color: '#f2f2f7', fontSize: 11 },
  note: { color: '#8ef58e', fontSize: 9, fontFamily: 'monospace', flexShrink: 1 },
})
