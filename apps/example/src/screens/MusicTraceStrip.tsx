import {
  armPreviewTrace,
  drainAllPreviewTrace,
  markPreviewTrace,
  previewMixLedger,
  previewSyncCounters,
  summariseOffsets,
} from '@pictor/video-android'
import React, { useCallback, useState } from 'react'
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

  const arm = useCallback(() => {
    const ok = armPreviewTrace(true, 25)
    setNote(ok ? 'armed @25ms' : 'unavailable')
  }, [])

  const drain = useCallback(() => {
    const page = drainAllPreviewTrace(150)
    const offsets = summariseOffsets(page.events)

    // Events first: holds, releases, realignments and transport transitions
    // are what attribute an excursion to a cause.
    const marks = page.events.filter((e) => e.type !== 'sample')
    for (let i = 0; i < marks.length; i += 10) say('TRACEEV', marks.slice(i, i + 10))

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
        Math.round(Number(e.v.presentedUs) / 1000),
        Number(e.v.videoWindow),
      ])
    for (let i = 0; i < series.length; i += 25) say('TRACESERIES', series.slice(i, i + 25))

    say('TRACESUM', {
      total: page.total,
      dropped: page.dropped,
      ...offsets,
      sync: previewSyncCounters(),
      ledger: previewMixLedger(),
    })
    setNote(
      `n=${offsets.playingSamples} worst=${(offsets.worstAbsUs / 1000).toFixed(0)}ms ` +
        `med=${(offsets.meanUs / 1000).toFixed(0)}ms drop=${page.dropped}`,
    )
  }, [])

  return (
    <View style={styles.strip}>
      {(
        [
          ['Arm', arm],
          ['Mark', () => markPreviewTrace('case')],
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
    bottom: 0,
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
